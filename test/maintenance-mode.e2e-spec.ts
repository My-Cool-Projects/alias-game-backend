import { randomUUID } from 'node:crypto';

import type { Socket } from 'socket.io-client';
import { DataSource } from 'typeorm';

import type { GameState, ServerMaintenance, WordAssigned } from './../src/game/game.types.js';
import { MaintenanceModeService } from './../src/settings/maintenance-mode.service.js';
import { cleanUp } from './support/database.js';
import { startGameRoom, type GameRoomKit, type Player } from './support/game-room.js';
import { send, sleep, waitFor } from './support/game-socket.js';

/** Long enough for a warning that would come to have come. */
const QUIET_MS = 500;

// The maintenance mode (game rules, section 13; decisions of 29.12.2026): no
// room is created and no game starts; lobbies stay open and running games
// finish. PostgreSQL holds it; a Redis channel tells each instance to warn its
// sockets (`server:maintenance`). Two instances share PostgreSQL and Redis.
describe('Maintenance mode (e2e)', () => {
  let kit: GameRoomKit;
  let dataSource: DataSource;
  let mode: MaintenanceModeService;
  let players: Player[];

  const createRoom = (player: Player) =>
    kit.rest(player, '/rooms').send({ language: 'en', themeId: kit.themeId, roundSeconds: 60 });

  const say = (socket: Socket, code: string, text: string) =>
    send(socket, 'chat:message', { code, clientId: randomUUID(), text });

  /** Every warning the sockets get from now on. */
  const warnings = (sockets: Socket[]) => {
    const got: ServerMaintenance[][] = sockets.map(() => []);
    sockets.forEach((socket, index) =>
      socket.on('server:maintenance', (event: ServerMaintenance) => got[index]!.push(event)),
    );
    return got;
  };

  beforeAll(async () => {
    kit = await startGameRoom(['Cat', 'Dog', 'Owl', 'Fox', 'Bee', 'Ant']);
    dataSource = kit.dataSource;
    mode = kit.first.app.get(MaintenanceModeService);
  }, 120_000);

  beforeEach(async () => {
    await cleanUp(dataSource, 'TRUNCATE "users" CASCADE');
    players = [];
    for (const nickname of ['Alice', 'Bob', 'Carol', 'Dave', 'Erin']) {
      players.push(await kit.insertPlayer(nickname));
    }
  });

  afterEach(async () => {
    kit.disconnectAll();
    await mode.set(false);
  });

  afterAll(async () => {
    await kit?.close();
  });

  it('warns the sockets on every instance, and refuses new rooms and games until it ends', async () => {
    const [alice, bob, carol, dave, erin] = players as [Player, Player, Player, Player, Player];
    const { code, socketOf } = await kit.lobby([
      [alice, 1],
      [bob, 1],
      [carol, 2],
      [dave, 2],
    ]);
    const sockets = [...socketOf.values()];
    const got = warnings(sockets);
    const warned = sockets.map((socket) =>
      waitFor<ServerMaintenance>(socket, 'server:maintenance'),
    );

    expect(await mode.set(true)).toBe(true);

    expect(await Promise.all(warned)).toEqual(sockets.map(() => ({ enabled: true })));
    const { body } = await createRoom(erin).expect(503);
    expect(body).toMatchObject({ statusCode: 503, code: 'MAINTENANCE_MODE' });
    const host = socketOf.get(alice.id)!;
    expect(await send(host, 'game:start', { code })).toEqual({
      ok: false,
      code: 'MAINTENANCE_MODE',
    });
    // The lobby stays open: players join it and talk.
    await kit.rest(erin, `/rooms/${code}/join`).expect(200);
    expect(await say(host, code, 'hello')).toEqual({ ok: true });

    const ended = sockets.map((socket) => waitFor<ServerMaintenance>(socket, 'server:maintenance'));
    expect(await mode.set(false)).toBe(true);

    expect(await Promise.all(ended)).toEqual(sockets.map(() => ({ enabled: false })));
    await sleep(QUIET_MS);
    // Once each, though both instances hear of each change.
    expect(got).toEqual(sockets.map(() => [{ enabled: true }, { enabled: false }]));
    // Erin, in no team, leaves first: every player of a starting game has one.
    await kit.rest(erin, `/rooms/${code}/leave`).expect(204);
    const started = waitFor<GameState>(host, 'game:state');
    expect(await send(host, 'game:start', { code })).toEqual({ ok: true });
    expect(await started).toMatchObject({ status: 'active' });
  });

  it('lets a running game finish its rounds', async () => {
    const [alice, bob, carol, dave] = players as [Player, Player, Player, Player];
    const { code, socketOf } = await kit.lobby([
      [alice, 1],
      [bob, 1],
      [carol, 2],
      [dave, 2],
    ]);
    const host = socketOf.get(alice.id)!;
    const ready = waitFor<GameState>(host, 'game:state');
    expect(await send(host, 'game:start', { code })).toEqual({ ok: true });
    const { round, players: seats } = await ready;
    await mode.set(true);

    const explainer = socketOf.get(round!.explainerId)!;
    const assigned = waitFor<WordAssigned>(explainer, 'word:assigned');
    expect(await send(explainer, 'round:start', { code })).toEqual({ ok: true });
    const { text } = await assigned;
    const teamNo = seats.find((p) => p.userId === round!.explainerId)!.teamNo;
    const guesser = seats.find((p) => p.teamNo === teamNo && p.userId !== round!.explainerId)!;
    const scored = waitFor<{ teams: { teamNo: number; score: number }[] }>(host, 'score:updated');
    expect(await say(socketOf.get(guesser.userId)!, code, text)).toEqual({ ok: true });

    expect((await scored).teams.find((t) => t.teamNo === teamNo)!.score).toBe(1);
  });

  it('warns a socket that connects while it is on, and none while it is off', async () => {
    const [alice, bob] = players as [Player, Player];
    const quiet = await kit.connect(alice, kit.second);
    const [quietGot] = warnings([quiet]);
    await sleep(QUIET_MS);
    expect(quietGot).toEqual([]);

    await mode.set(true);
    const late = await kit.connect(bob, kit.second);
    const [lateGot] = warnings([late]);
    await sleep(QUIET_MS);

    expect(lateGot).toEqual([{ enabled: true }]);
  });

  it('is read from PostgreSQL: an instance that missed the change still refuses', async () => {
    await dataSource.query(
      `UPDATE "app_settings" SET "maintenance" = true, "maintenanceSince" = now()`,
    );

    const { body } = await createRoom(players[0]!).expect(503);

    expect(body).toMatchObject({ code: 'MAINTENANCE_MODE' });
  });

  it('changes nothing when it already is so, but warns the sockets again', async () => {
    const socket = await kit.connect(players[0]!, kit.second);
    await mode.set(true);
    await sleep(QUIET_MS);
    const [got] = warnings([socket]);

    expect(await mode.set(true)).toBe(false);
    await sleep(QUIET_MS);

    expect(got).toEqual([{ enabled: true }]);
    const [{ maintenanceSince }] = (await dataSource.query(
      'SELECT "maintenanceSince" FROM "app_settings"',
    )) as [{ maintenanceSince: Date }];
    expect(await mode.set(true)).toBe(false);
    expect(
      (
        (await dataSource.query('SELECT "maintenanceSince" FROM "app_settings"')) as [
          { maintenanceSince: Date },
        ]
      )[0].maintenanceSince,
    ).toEqual(maintenanceSince);
    expect(await mode.set(false)).toBe(true);
    expect(await mode.set(false)).toBe(false);
  });
});
