import { randomUUID } from 'node:crypto';

import { getQueueToken } from '@nestjs/bullmq';

import type { Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import type { Socket } from 'socket.io-client';
import { DataSource } from 'typeorm';

import type { ChatHistory } from './../src/chat/chat.types.js';
import { GameRecovery } from './../src/game/game-recovery.service.js';
import {
  DOWNTIME_EXTEND_AFTER_MS,
  HEARTBEAT_KEY,
  RECOVERY_LOCK_KEY,
  ROUND_TIMERS_QUEUE,
} from './../src/game/game.constants.js';
import type { GameState, WordAssigned } from './../src/game/game.types.js';
import { REDIS_CLIENT } from './../src/redis/redis.module.js';
import {
  buildApp,
  startAppProcess,
  type AppBuild,
  type AppProcess,
} from './support/app-process.js';
import { cleanUp } from './support/database.js';
import { startGameRoom, type GameRoomKit, type Player } from './support/game-room.js';
import { send, sleep, waitFor } from './support/game-socket.js';

/** A downtime the next instance makes up for: over DOWNTIME_EXTEND_AFTER_MS. */
const DOWNTIME_MS = DOWNTIME_EXTEND_AFTER_MS + 1_000;
/** How long a game's version must stay the same to count as settled, and how often to look. */
const SETTLE_MS = 300;
const SETTLE_ATTEMPTS = 20;

// Chaos (sprint 6): an instance is killed with SIGKILL in the middle of a
// round, so no shutdown code runs: its sockets drop without server:restarting
// and its connections to PostgreSQL and Redis just close. The game must stay
// as it was committed: no point lost or counted twice, the chat kept, and the
// round goes on. Killed instances run in processes of their own, built from
// the current sources; the two in-process instances of the kit write no
// heartbeat, so once the processes are gone the game counts as down.
describe('Game chaos (e2e)', () => {
  let kit: GameRoomKit;
  let dataSource: DataSource;
  let queue: Queue;
  let redis: Redis;
  let build: AppBuild;
  let processes: AppProcess[];
  let players: Player[];

  const say = (socket: Socket, code: string, text: string, clientId = randomUUID()) =>
    send(socket, 'chat:message', { code, clientId, text });

  interface Table {
    code: string;
    gameId: string;
    socketOf: Map<string, Socket>;
    state: GameState;
    /** The word on the explainer's screen. */
    word: string;
  }

  /**
   * The players in their teams, each on the instance given (the first one
   * hosts), their game started and its first round running.
   */
  const playOn = async (seats: [Player, 1 | 2, { url: string }][]): Promise<Table> => {
    const [hostPlayer] = seats[0]!;
    const { body } = await kit
      .rest(hostPlayer, '/rooms')
      .send({ language: 'en', themeId: kit.themeId, roundSeconds: 60 })
      .expect(201);
    const { code } = body as { code: string };
    const socketOf = new Map<string, Socket>();
    for (const [player, teamNo, instance] of seats) {
      if (player !== hostPlayer) await kit.rest(player, `/rooms/${code}/join`).expect(200);
      const socket = await kit.connect(player, instance);
      socketOf.set(player.id, socket);
      expect(await send(socket, 'team:join', { code, teamNo })).toEqual({ ok: true });
    }
    const host = socketOf.get(hostPlayer.id)!;
    const started = waitFor<GameState>(host, 'game:state');
    expect(await send(host, 'game:start', { code })).toEqual({ ok: true });
    const explainer = socketOf.get((await started).round!.explainerId)!;
    const assigned = waitFor<WordAssigned>(explainer, 'word:assigned');
    const running = waitFor<GameState>(explainer, 'game:state');
    expect(await send(explainer, 'round:start', { code })).toEqual({ ok: true });
    const [{ text: word }, state] = await Promise.all([assigned, running]);
    const [{ id: gameId }] = (await dataSource.query(
      `SELECT g."id" FROM "games" g JOIN "rooms" r ON r."id" = g."roomId" WHERE r."code" = $1`,
      [code],
    )) as [{ id: string }];
    return { code, gameId, socketOf, state, word };
  };

  /** The explainer's teammate: the one who guesses. */
  const guesserOf = (table: Table) => {
    const { explainerId, teamNo } = table.state.round!;
    return table.state.players.find((p) => p.teamNo === teamNo && p.userId !== explainerId)!.userId;
  };

  /** The guesser answers the word on screen; resolves with the next word. */
  const guess = async (table: Table): Promise<string> => {
    const explainer = table.socketOf.get(table.state.round!.explainerId)!;
    const next = waitFor<WordAssigned>(explainer, 'word:assigned');
    expect(await say(table.socketOf.get(guesserOf(table))!, table.code, table.word)).toEqual({
      ok: true,
    });
    table.word = (await next).text;
    return table.word;
  };

  /** What PostgreSQL holds of the game: the score must match its events. */
  const ledger = async (gameId: string) => {
    const teams = (await dataSource.query(
      `SELECT t."teamNo", t."score",
         (SELECT coalesce(sum(e."delta"), 0)::int FROM "score_events" e
          WHERE e."gameId" = t."gameId" AND e."teamNo" = t."teamNo") AS "events"
       FROM "game_teams" t WHERE t."gameId" = $1 ORDER BY t."teamNo"`,
      [gameId],
    )) as { teamNo: number; score: number; events: number }[];
    const [{ guessed }] = (await dataSource.query(
      `SELECT count(*)::int AS "guessed" FROM "round_words" w
       JOIN "rounds" r ON r."id" = w."roundId"
       WHERE r."gameId" = $1 AND w."result" = 'guessed'`,
      [gameId],
    )) as [{ guessed: number }];
    const [round] = (await dataSource.query(
      `SELECT "id", "status", "endsAt" FROM "rounds"
       WHERE "gameId" = $1 AND "status" IN ('ready', 'active', 'paused')`,
      [gameId],
    )) as { id: string; status: string; endsAt: Date | null }[];
    return { teams, guessed, round };
  };

  /**
   * Waits until the game runs and its presence checks are over: its version
   * stays the same for a while.
   */
  const settled = async (gameId: string) => {
    const read = async () =>
      (
        (await dataSource.query('SELECT "status", "version" FROM "games" WHERE "id" = $1', [
          gameId,
        ])) as { status: string; version: number }[]
      )[0]!;
    let last = await read();
    for (let attempt = 0; attempt < SETTLE_ATTEMPTS; attempt++) {
      await sleep(SETTLE_MS);
      const now = await read();
      if (now.status === 'active' && now.version === last.version) return;
      last = now;
    }
    throw new Error(`The game did not settle: ${JSON.stringify(last)}`);
  };

  /**
   * New sockets of the players on the instance. Until all are back a team may
   * have fewer than two players connected, which pauses the game: what
   * room:sync tells each is read once it runs again.
   */
  const rejoin = async (ids: string[], instance: { url: string }, table: Table) => {
    for (const id of ids) {
      table.socketOf.set(
        id,
        await kit.connect(
          players.find((p) => p.id === id)!,
          instance,
        ),
      );
    }
    await settled(table.gameId);
    const synced = [];
    for (const id of ids) {
      const socket = table.socketOf.get(id)!;
      const history = waitFor<ChatHistory>(socket, 'chat:history');
      const state = waitFor<GameState>(socket, 'game:state');
      const word =
        id === table.state.round!.explainerId
          ? waitFor<WordAssigned>(socket, 'word:assigned')
          : undefined;
      expect(await send(socket, 'room:sync')).toEqual({ ok: true });
      synced.push({ history: await history, state: await state, word: await word });
    }
    return synced;
  };

  const killed = (process: AppProcess, sockets: Socket[]) => {
    const dropped = sockets.map((socket) => waitFor<string>(socket, 'disconnect'));
    return Promise.all([process.kill(), ...dropped]).then(([, ...reasons]) => reasons);
  };

  beforeAll(async () => {
    [kit, build] = await Promise.all([
      startGameRoom(['Cat', 'Dog', 'Owl', 'Fox', 'Bee', 'Ant', 'Elk', 'Yak']),
      buildApp(),
    ]);
    dataSource = kit.dataSource;
    queue = kit.first.app.get<Queue>(getQueueToken(ROUND_TIMERS_QUEUE));
    redis = kit.first.app.get<Redis>(REDIS_CLIENT);
    for (const instance of [kit.first, kit.second]) instance.app.get(GameRecovery).stopHeartbeat();
  }, 180_000);

  beforeEach(async () => {
    processes = [];
    await queue.obliterate({ force: true });
    await redis.del(RECOVERY_LOCK_KEY);
    await redis.set(HEARTBEAT_KEY, String(Date.now()));
    await cleanUp(dataSource, 'TRUNCATE "users" CASCADE');
    players = [];
    for (const nickname of ['Alice', 'Bob', 'Carol', 'Dave']) {
      players.push(await kit.insertPlayer(nickname));
    }
  });

  afterEach(async () => {
    kit.disconnectAll();
    await Promise.all(processes.map((process) => process.kill()));
  });

  afterAll(async () => {
    await kit?.close();
    build?.remove();
  });

  const start = async () => {
    const process = await startAppProcess(build);
    processes.push(process);
    return process;
  };

  it('keeps the round of an instance killed mid-round, for players back on another', async () => {
    const doomed = await start();
    const [alice, bob, carol, dave] = players as [Player, Player, Player, Player];
    const table = await playOn([
      [alice, 1, kit.first],
      [bob, 1, doomed],
      [carol, 2, kit.first],
      [dave, 2, doomed],
    ]);
    const answered = table.word;
    await guess(table);
    const before = await ledger(table.gameId);
    const teamNo = table.state.round!.teamNo;

    const reasons = await killed(
      doomed,
      [bob, dave].map((p) => table.socketOf.get(p.id)!),
    );

    // No server:restarting, no close by the server: the connection just drops.
    expect(reasons).toEqual(['transport close', 'transport close']);
    expect(await ledger(table.gameId)).toEqual(before);
    for (const { history, state, word } of await rejoin([bob.id, dave.id], kit.second, table)) {
      expect(history.messages.map((m) => m.text)).toContain(answered);
      expect(state).toMatchObject({ status: 'active', round: { status: 'active' } });
      expect(state.teams.find((t) => t.teamNo === teamNo)!.score).toBe(1);
      if (word) expect(word.text).toBe(table.word);
    }
    await guess(table);
    const after = await ledger(table.gameId);
    expect(after.teams.find((t) => t.teamNo === teamNo)).toEqual({ teamNo, score: 2, events: 2 });
    expect(after.guessed).toBe(2);
    expect(after.round).toMatchObject({ id: before.round!.id, status: 'active' });
  }, 60_000);

  it('moves the round on by the downtime when every instance was killed', async () => {
    const doomed = await start();
    const four = players.slice(0, 4);
    const table = await playOn(four.map((p, index) => [p, index < 2 ? 1 : 2, doomed]));
    const answered = table.word;
    await guess(table);
    const before = await ledger(table.gameId);
    const teamNo = table.state.round!.teamNo;

    await killed(doomed, [...table.socketOf.values()]);
    const leftAtKill = before.round!.endsAt!.getTime() - Date.now();
    await sleep(DOWNTIME_MS);
    const next = await start();

    const after = await ledger(table.gameId);
    expect(after.teams).toEqual(before.teams);
    expect(after.guessed).toBe(before.guessed);
    expect(after.round).toMatchObject({ id: before.round!.id, status: 'active' });
    const synced = await rejoin(
      four.map((p) => p.id),
      next,
      table,
    );
    // The round lost to the crash only the moments the next instance ran before
    // the players' pause, not the downtime: it found the heartbeat stale and
    // moved the deadline.
    const leftNow = (await ledger(table.gameId)).round!.endsAt!.getTime() - Date.now();
    expect(leftNow).toBeLessThanOrEqual(leftAtKill);
    expect(leftNow).toBeGreaterThan(leftAtKill - 5_000);
    for (const { history, state, word } of synced) {
      expect(history.messages.map((m) => m.text)).toContain(answered);
      expect(state).toMatchObject({ status: 'active', round: { status: 'active' } });
      expect(state.teams.find((t) => t.teamNo === teamNo)!.score).toBe(1);
      if (word) expect(word.text).toBe(table.word);
    }
    await guess(table);
    expect((await ledger(table.gameId)).teams.find((t) => t.teamNo === teamNo)).toEqual({
      teamNo,
      score: 2,
      events: 2,
    });
  }, 90_000);
});
