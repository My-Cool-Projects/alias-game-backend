import { PasswordHasher } from '@nestjs/authentication';
import { getDataSourceToken } from '@nestjs/typeorm';

import { io, Socket } from 'socket.io-client';
import request from 'supertest';
import { DataSource } from 'typeorm';

import { PROTOCOL_VERSION } from './../src/game/game.constants.js';
import type { GameState, RoomState } from './../src/game/game.types.js';
import { GamePoolService } from './../src/words/game-pool.service.js';
import { cleanUp } from './support/database.js';
import { send, startApp, stateWhere, waitFor, type Instance } from './support/game-socket.js';

const PASSWORD = 'correct horse battery';

interface Player {
  id: string;
  token: string;
}

// game:start on the game socket: the host's checks, the teams' checks, the
// game it writes and the snapshots the room gets. Two instances share one
// Redis, as behind a load balancer; PostgreSQL and Redis come from
// Testcontainers.
describe('Game start (e2e)', () => {
  const hasher = new PasswordHasher({ logN: 10 });
  let passwordHash: string;
  let first: Instance;
  let second: Instance;
  let dataSource: DataSource;
  let themeId: number;
  let alice: Player;
  let bob: Player;
  let carol: Player;
  let dave: Player;
  const sockets: Socket[] = [];

  const insertPlayer = async (nickname: string): Promise<Player> => {
    const email = `${nickname.toLowerCase()}@example.com`;
    const [{ id }] = (await dataSource.query(
      `INSERT INTO "users" ("email", "nickname", "nicknameNorm", "role", "dataConsentAt",
         "passwordHash", "activatedAt")
       VALUES ($1, $2::varchar, lower($2::varchar), 'player', now(), $3, now()) RETURNING "id"`,
      [email, nickname, passwordHash],
    )) as [{ id: string }];
    const { body } = await request(first.app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email, password: PASSWORD })
      .expect(200);
    return { id, token: (body as { accessToken: string }).accessToken };
  };

  const rest = (player: Player, path: string) =>
    request(first.app.getHttpServer())
      .post(`/api/v1${path}`)
      .set('Authorization', `Bearer ${player.token}`);

  const connect = async (player: Player, instance = first) => {
    const socket = io(instance.url, {
      transports: ['websocket'],
      reconnection: false,
      forceNew: true,
      auth: { token: player.token, protocolVersion: PROTOCOL_VERSION },
    });
    sockets.push(socket);
    await waitFor(socket, 'connect');
    return socket;
  };

  /**
   * A room of Alice with the players in the teams given (null: no team), and
   * a socket of each; the sockets are in the room's channel.
   */
  const lobby = async (teams: [Player, 1 | 2 | null][]) => {
    const { body } = await rest(alice, '/rooms')
      .send({ language: 'en', themeId, roundSeconds: 60 })
      .expect(201);
    const { code } = body as { code: string };
    const socketOf = new Map<string, Socket>();
    for (const [index, [player, teamNo]] of teams.entries()) {
      if (player !== alice) await rest(player, `/rooms/${code}/join`).expect(200);
      // Every other socket on the second instance.
      const socket = await connect(player, index % 2 === 0 ? first : second);
      socketOf.set(player.id, socket);
      if (teamNo !== null) {
        expect(await send(socket, 'team:join', { code, teamNo })).toEqual({ ok: true });
      }
    }
    return { code, socketOf };
  };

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
    first = await startApp(hasher);
    second = await startApp(hasher);
    dataSource = first.app.get<DataSource>(getDataSourceToken());
    passwordHash = await hasher.hash(PASSWORD);
    await dataSource.query(
      'TRUNCATE "words", "theme_translations", "themes" RESTART IDENTITY CASCADE',
    );
    [{ id: themeId }] = (await dataSource.query(
      `INSERT INTO "themes" ("code") VALUES ('animals') RETURNING "id"`,
    )) as [{ id: number }];
    await dataSource.query(
      `INSERT INTO "words" ("themeId", "language", "text", "textNorm")
       VALUES ($1, 'en', 'Cat', 'cat'), ($1, 'en', 'Dog', 'dog')`,
      [themeId],
    );
  });

  beforeEach(async () => {
    await cleanUp(dataSource, 'TRUNCATE "users" CASCADE');
    alice = await insertPlayer('Alice');
    bob = await insertPlayer('Bob');
    carol = await insertPlayer('Carol');
    dave = await insertPlayer('Dave');
  });

  afterEach(() => {
    sockets.splice(0).forEach((socket) => socket.disconnect());
  });

  afterAll(async () => {
    await first.app.close();
    await second.app.close();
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
        skipsUsed: 0,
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
