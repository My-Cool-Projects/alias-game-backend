import type { Socket } from 'socket.io-client';
import { DataSource } from 'typeorm';

import type { GameState, RoomState } from './../src/game/game.types.js';
import { GamePoolService } from './../src/words/game-pool.service.js';
import { cleanUp } from './support/database.js';
import { startGameRoom, type GameRoomKit, type Player } from './support/game-room.js';
import { send, stateWhere, waitFor, type Instance } from './support/game-socket.js';

// game:start on the game socket: the host's checks, the teams' checks, the
// game it writes and the snapshots the room gets. Two instances share one
// Redis, as behind a load balancer; PostgreSQL and Redis come from
// Testcontainers.
describe('Game start (e2e)', () => {
  let kit: GameRoomKit;
  let first: Instance;
  let second: Instance;
  let dataSource: DataSource;
  let alice: Player;
  let bob: Player;
  let carol: Player;
  let dave: Player;

  const insertPlayer = (nickname: string) => kit.insertPlayer(nickname);
  const rest = (player: Player, path: string) => kit.rest(player, path);
  const connect = (player: Player, instance?: Instance): Promise<Socket> =>
    kit.connect(player, instance);
  const lobby = (teams: [Player, 1 | 2 | null][]) => kit.lobby(teams);

  const twoOnTwo = () =>
    lobby([
      [alice, 1],
      [bob, 1],
      [carol, 2],
      [dave, 2],
    ]);

  const countGames = async () =>
    Number(
      ((await dataSource.query('SELECT count(*) AS "n" FROM "games"')) as [{ n: string }])[0].n,
    );

  const roomStatus = async (code: string) =>
    (
      (await dataSource.query('SELECT "status" FROM "rooms" WHERE "code" = $1', [code])) as [
        { status: string },
      ]
    )[0].status;

  beforeAll(async () => {
    kit = await startGameRoom(['Cat', 'Dog']);
    ({ first, second, dataSource } = kit);
  });

  beforeEach(async () => {
    await cleanUp(dataSource, 'TRUNCATE "users" CASCADE');
    alice = await insertPlayer('Alice');
    bob = await insertPlayer('Bob');
    carol = await insertPlayer('Carol');
    dave = await insertPlayer('Dave');
  });

  afterEach(() => {
    kit.disconnectAll();
  });

  afterAll(async () => {
    await kit.close();
  });

  it('starts the game: every player, on any instance, gets the room playing and the game', async () => {
    const { code, socketOf } = await twoOnTwo();
    const all = [...socketOf.values()];
    const rooms = all.map((socket) => stateWhere(socket, (state) => state.status === 'playing'));
    const games = all.map((socket) => waitFor<GameState>(socket, 'game:state'));

    expect(await send(socketOf.get(alice.id)!, 'game:start', { code })).toEqual({ ok: true });

    const roomStates: RoomState[] = await Promise.all(rooms);
    expect(new Set(roomStates.map((state) => state.version)).size).toBe(1);
    const states = await Promise.all(games);
    const [state] = states;
    for (const other of states)
      expect({ ...other, serverTime: 0 }).toEqual({ ...state, serverTime: 0 });

    expect(state).toEqual({
      code,
      version: 0,
      status: 'active',
      pausedUntil: null,
      winnerTeam: null,
      startedAt: expect.any(String),
      finishedAt: null,
      teams: [
        { teamNo: 1, score: 0 },
        { teamNo: 2, score: 0 },
      ],
      players: expect.arrayContaining([
        { userId: alice.id, teamNo: 1, left: false },
        { userId: bob.id, teamNo: 1, left: false },
        { userId: carol.id, teamNo: 2, left: false },
        { userId: dave.id, teamNo: 2, left: false },
      ]),
      round: {
        number: 1,
        teamNo: expect.any(Number),
        explainerId: expect.any(String),
        status: 'ready',
        startedAt: null,
        endsAt: null,
        remainingMs: null,
        explainerAwayUntil: null,
        skipsUsed: 0,
        guessedWords: [],
      },
      serverTime: expect.any(String),
    });
    expect(state.players).toHaveLength(4);
    // The explainer is a player of the team whose turn it is.
    const round = state.round!;
    expect(state.players).toContainEqual({
      userId: round.explainerId,
      teamNo: round.teamNo,
      left: false,
    });
    // Nobody gets a word yet.
    expect(JSON.stringify(states)).not.toMatch(/cat|dog/i);

    const [{ roomId }] = (await dataSource.query('SELECT "roomId" FROM "games"')) as [
      { roomId: string },
    ];
    expect(await first.app.get(GamePoolService).size(roomId)).toBe(2);
    expect(await roomStatus(code)).toBe('playing');
  });

  it('gives the snapshot of the game on room:sync', async () => {
    const { code, socketOf } = await twoOnTwo();
    const bobSocket = socketOf.get(bob.id)!;
    const started = waitFor<GameState>(bobSocket, 'game:state');
    await send(socketOf.get(alice.id)!, 'game:start', { code });
    const pushed = await started;

    const synced = waitFor<GameState>(bobSocket, 'game:state');
    expect(await send(bobSocket, 'room:sync')).toEqual({ ok: true });

    expect({ ...(await synced), serverTime: 0 }).toEqual({ ...pushed, serverTime: 0 });
  });

  it('sends no game snapshot on room:sync in the lobby', async () => {
    const { socketOf } = await twoOnTwo();
    const bobSocket = socketOf.get(bob.id)!;
    let games = 0;
    bobSocket.on('game:state', () => games++);
    const synced = waitFor<RoomState>(bobSocket, 'room:state');

    await send(bobSocket, 'room:sync');
    await synced;

    expect(games).toBe(0);
  });

  it.each([
    ['a player who is not the host', () => bob, 'NOT_HOST'],
    ['a user who is not in the room', () => dave, 'NOT_IN_ROOM'],
  ])('refuses %s', async (_, who, code) => {
    const room = await lobby([
      [alice, 1],
      [bob, 1],
      [carol, 2],
    ]);
    const socket = room.socketOf.get(who().id) ?? (await connect(who()));

    expect(await send(socket, 'game:start', { code: room.code })).toEqual({ ok: false, code });
    expect(await countGames()).toBe(0);
  });

  it('refuses to start while a player has no team', async () => {
    const { code, socketOf } = await lobby([
      [alice, 1],
      [bob, 1],
      [carol, 2],
      [dave, 2],
    ]);
    const eve = await insertPlayer('Eve');
    await rest(eve, `/rooms/${code}/join`).expect(200);

    expect(await send(socketOf.get(alice.id)!, 'game:start', { code })).toEqual({
      ok: false,
      code: 'PLAYER_WITHOUT_TEAM',
    });
    expect(await countGames()).toBe(0);
    expect(await roomStatus(code)).toBe('lobby');
  });

  it.each([
    [
      'team 2 has one player',
      [
        [1, 1],
        [2, 1],
        [3, 2],
      ],
    ],
    [
      'team 1 has one player',
      [
        [1, 1],
        [2, 2],
        [3, 2],
      ],
    ],
    [
      'team 2 has nobody',
      [
        [1, 1],
        [2, 1],
        [3, 1],
      ],
    ],
  ] as const)('refuses to start when %s', async (_, teams) => {
    const players = [alice, bob, carol];
    const { code, socketOf } = await lobby(
      teams.map(([index, teamNo]) => [players[index - 1]!, teamNo]),
    );

    expect(await send(socketOf.get(alice.id)!, 'game:start', { code })).toEqual({
      ok: false,
      code: 'TEAM_TOO_SMALL',
    });
    expect(await countGames()).toBe(0);
  });

  it('starts with teams of different sizes', async () => {
    const eve = await insertPlayer('Eve');
    const { code, socketOf } = await lobby([
      [alice, 1],
      [bob, 1],
      [carol, 1],
      [dave, 2],
      [eve, 2],
    ]);

    expect(await send(socketOf.get(alice.id)!, 'game:start', { code })).toEqual({ ok: true });
    expect(await countGames()).toBe(1);
  });

  it('starts once: a second start, also at the same time, is ROOM_IN_GAME', async () => {
    const { code, socketOf } = await twoOnTwo();
    const host = socketOf.get(alice.id)!;
    const other = await connect(alice, second);

    const acks = await Promise.all([
      send(host, 'game:start', { code }),
      send(other, 'game:start', { code }),
    ]);

    expect(acks).toEqual(
      expect.arrayContaining([{ ok: true }, { ok: false, code: 'ROOM_IN_GAME' }]),
    );
    expect(await send(host, 'game:start', { code })).toEqual({ ok: false, code: 'ROOM_IN_GAME' });
    expect(await countGames()).toBe(1);
    const [{ n }] = (await dataSource.query('SELECT count(*) AS "n" FROM "rounds"')) as [
      { n: string },
    ];
    expect(Number(n)).toBe(1);
  });

  it('keeps the lobby closed once the game runs', async () => {
    const { code, socketOf } = await twoOnTwo();
    await send(socketOf.get(alice.id)!, 'game:start', { code });

    expect(await send(socketOf.get(bob.id)!, 'team:join', { code, teamNo: 2 })).toEqual({
      ok: false,
      code: 'ROOM_IN_GAME',
    });
    expect(
      await send(socketOf.get(alice.id)!, 'room:settings', { code, roundSeconds: 30 }),
    ).toEqual({ ok: false, code: 'ROOM_IN_GAME' });
  });

  it("refuses a theme with no word in the room's dictionary version, starting nothing", async () => {
    const { code, socketOf } = await twoOnTwo();
    // Words added after the room was created are not in its version.
    const [{ id: later }] = (await dataSource.query(
      `INSERT INTO "themes" ("code") VALUES ('later') RETURNING "id"`,
    )) as [{ id: number }];
    await dataSource.query(
      `INSERT INTO "words" ("themeId", "language", "text", "textNorm") VALUES ($1, 'en', 'Owl', 'owl')`,
      [later],
    );
    const host = socketOf.get(alice.id)!;
    expect(await send(host, 'room:settings', { code, themeId: later })).toEqual({ ok: true });

    expect(await send(host, 'game:start', { code })).toEqual({ ok: false, code: 'NO_WORDS' });
    expect(await countGames()).toBe(0);
    expect(await roomStatus(code)).toBe('lobby');
  });

  it('validates the room code', async () => {
    const { socketOf } = await twoOnTwo();

    expect(await send(socketOf.get(alice.id)!, 'game:start', { code: 'nope' })).toMatchObject({
      ok: false,
      code: 'VALIDATION_FAILED',
    });
  });
});
