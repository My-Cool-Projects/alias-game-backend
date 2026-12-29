import { randomUUID } from 'node:crypto';

import { getQueueToken } from '@nestjs/bullmq';

import type { Queue, Worker } from 'bullmq';
import type { Redis } from 'ioredis';
import type { Socket } from 'socket.io-client';
import { DataSource, type QueryRunner } from 'typeorm';

import type { ChatHistory } from './../src/chat/chat.types.js';
import { GameRecovery } from './../src/game/game-recovery.service.js';
import {
  DOWNTIME_EXTEND_AFTER_MS,
  EXPLAINER_AWAY_SECONDS,
  HEARTBEAT_INTERVAL_MS,
  HEARTBEAT_KEY,
  INSTANCE_STALE_AFTER_MS,
  INSTANCES_KEY,
  RECOVERY_LOCK_KEY,
  RECOVERY_LOCK_MS,
  ROUND_END_JOB,
  ROUND_TIMERS_QUEUE,
} from './../src/game/game.constants.js';
import type { GameState, RoundEnded, WordAssigned } from './../src/game/game.types.js';
import { RoundTimerProcessor } from './../src/game/round-timer.processor.js';
import { REDIS_CLIENT } from './../src/redis/redis.module.js';
import {
  buildApp,
  startAppProcess,
  type AppBuild,
  type AppProcess,
  type StartOptions,
} from './support/app-process.js';
import { cleanUp } from './support/database.js';
import { startGameRoom, type GameRoomKit, type Player } from './support/game-room.js';
import { send, sleep, waitFor } from './support/game-socket.js';

/** A downtime the next instance makes up for: over DOWNTIME_EXTEND_AFTER_MS. */
const DOWNTIME_MS = DOWNTIME_EXTEND_AFTER_MS + 1_000;
/** How long a game's version must stay the same to count as settled, and how often to look. */
const SETTLE_MS = 300;
const SETTLE_ATTEMPTS = 20;
/**
 * BullMQ's defaults: a worker renews the lock of its job every 15 s and the
 * lock lasts 30 s; every 30 s a worker moves the jobs whose lock ran out back
 * to the queue. A job of a killed worker runs again within about a minute.
 */
const STALLED_JOB_BACK_MS = 75_000;

// Chaos (sprint 6): an instance is killed with SIGKILL in the middle of a
// round, so no shutdown code runs: its sockets drop without server:restarting
// and its connections to PostgreSQL and Redis just close. The game must stay
// as it was committed: no point lost or counted twice, the chat kept, and the
// round goes on. Killed instances run in processes of their own, built from
// the current sources; the two in-process instances of the kit write no
// heartbeat, so once the processes are gone the game counts as down, and an
// instance that sees another die is a process too.
describe('Game chaos (e2e)', () => {
  let kit: GameRoomKit;
  let dataSource: DataSource;
  let queue: Queue;
  let redis: Redis;
  let build: AppBuild;
  let processes: AppProcess[];
  let players: Player[];
  /** The round timer workers of the kit's two instances. */
  let workers: Worker[];
  /** A transaction of the test that holds a game's row. */
  let held: QueryRunner | undefined;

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
    workers = [kit.first, kit.second].map(
      (instance) => instance.app.get(RoundTimerProcessor).worker,
    );
  }, 180_000);

  beforeEach(async () => {
    processes = [];
    await queue.obliterate({ force: true });
    await redis.del(RECOVERY_LOCK_KEY, INSTANCES_KEY);
    await redis.set(HEARTBEAT_KEY, String(Date.now()));
    await cleanUp(dataSource, 'TRUNCATE "users" CASCADE');
    players = [];
    for (const nickname of ['Alice', 'Bob', 'Carol', 'Dave', 'Erin', 'Frank']) {
      players.push(await kit.insertPlayer(nickname));
    }
  });

  afterEach(async () => {
    await release();
    for (const worker of workers) if (worker.isPaused()) await worker.resume();
    kit.disconnectAll();
    await Promise.all(processes.map((process) => process.kill()));
  });

  afterAll(async () => {
    await kit?.close();
    build?.remove();
  });

  const start = async (options?: StartOptions) => {
    const process = await startAppProcess(build, options);
    processes.push(process);
    return process;
  };

  /**
   * Holds the game's row until release(): whoever changes the game next
   * waits inside its transaction, where the test kills it.
   */
  const hold = async (gameId: string) => {
    held = dataSource.createQueryRunner();
    await held.connect();
    await held.startTransaction();
    await held.query('SELECT 1 FROM "games" WHERE "id" = $1 FOR UPDATE', [gameId]);
  };

  const release = async () => {
    if (!held) return;
    await held.rollbackTransaction();
    await held.release();
    held = undefined;
  };

  /** Resolves when some transaction waits for a lock: for the game's row, the test's only one. */
  const blocked = async () => {
    for (;;) {
      const [{ waiting }] = (await dataSource.query(
        'SELECT count(*)::int AS "waiting" FROM pg_locks WHERE NOT "granted"',
      )) as [{ waiting: number }];
      if (waiting > 0) return;
      await sleep(100);
    }
  };

  /**
   * Stops the kit's instances taking round timers: only the processes run
   * them. A paused worker still takes the job its pending fetch returns (it
   * blocks for up to 10 s), so wait until its fetching loop is over.
   */
  const pauseKitTimers = async () => {
    await Promise.all(workers.map((worker) => worker.pause(true)));
    while (workers.some((worker) => worker.isRunning())) await sleep(100);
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
    // Nobody is connected yet: the next instance may have paused the game already.
    expect(after.round).toMatchObject({ id: before.round!.id });
    const synced = await rejoin(
      four.map((p) => p.id),
      next,
      table,
    );
    // The round lost to the crash only the moments the next instance ran before the pause,
    // not the downtime: it found the heartbeat stale and moved the deadline.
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

  it('gives an explainer gone with a killed instance 20 seconds from its last heartbeat', async () => {
    const [survivor, doomed] = await Promise.all([start(), start()]);
    // 3 on 3: without the explainer their team still has two players, so no pause.
    const table = await playOn(players.map((p, index) => [p, index < 3 ? 1 : 2, survivor]));
    const explainerId = table.state.round!.explainerId;
    // The explainer's only socket moves to the instance about to die.
    const moved = await kit.connect(
      players.find((p) => p.id === explainerId)!,
      doomed,
    );
    table.socketOf.get(explainerId)!.disconnect();
    await sleep(500);
    const watcher = table.socketOf.get(guesserOf(table))!;
    const away = new Promise<GameState>((resolve) => {
      const listener = (state: GameState) => {
        if (!state.round?.explainerAwayUntil) return;
        watcher.off('game:state', listener);
        resolve(state);
      };
      watcher.on('game:state', listener);
    });
    const ended = waitFor<RoundEnded>(watcher, 'round:ended');

    await killed(doomed, [moved]);
    const killedAt = Date.now();

    const { round } = await away;
    // Found by the survivor within three heartbeats missed and one of its own.
    expect(Date.now() - killedAt).toBeLessThan(INSTANCE_STALE_AFTER_MS + 2 * HEARTBEAT_INTERVAL_MS);
    // Counted from the dead instance's last heartbeat, at most one interval before the kill.
    const until = new Date(round!.explainerAwayUntil!).getTime() - killedAt;
    expect(until).toBeLessThanOrEqual(EXPLAINER_AWAY_SECONDS * 1_000 + 500);
    expect(until).toBeGreaterThan(EXPLAINER_AWAY_SECONDS * 1_000 - HEARTBEAT_INTERVAL_MS - 1_000);
    expect(await ended).toMatchObject({ reason: 'explainerGone', explainerId });
  }, 60_000);

  it('ends the round once when the instance running its timer is killed', async () => {
    const doomed = await start();
    const four = players.slice(0, 4);
    const table = await playOn(four.map((p, index) => [p, index < 2 ? 1 : 2, kit.first]));
    await guess(table);
    const before = await ledger(table.gameId);
    const watcher = table.socketOf.get(guesserOf(table))!;
    const endings: RoundEnded[] = [];
    watcher.on('round:ended', (ended: RoundEnded) => endings.push(ended));
    const ended = waitFor<RoundEnded>(watcher, 'round:ended');

    // The round is due now, and its timer runs at once on the process, the only worker left.
    await pauseKitTimers();
    await hold(table.gameId);
    await dataSource.query('UPDATE "rounds" SET "endsAt" = now() WHERE "id" = $1', [
      before.round!.id,
    ]);
    const due = await ledger(table.gameId);
    const [timer] = (await queue.getDelayed()).filter((job) => job.name === ROUND_END_JOB);
    await timer!.promote();
    await blocked();
    expect(await timer!.getState()).toBe('active');

    // Killed inside the timer's transaction: PostgreSQL rolls it back, the job's lock runs out.
    await doomed.kill();
    await release();
    expect(await ledger(table.gameId)).toEqual(due);
    await Promise.all(workers.map((worker) => worker.resume()));

    const killedAt = Date.now();
    expect(await ended).toMatchObject({ reason: 'timeUp', number: 1 });
    expect(Date.now() - killedAt).toBeLessThan(STALLED_JOB_BACK_MS);
    expect(await timer!.getState()).toBe('completed');
    await sleep(1_000);
    expect(endings).toHaveLength(1);
    const after = await ledger(table.gameId);
    expect(after.teams).toEqual(before.teams);
    expect(after.guessed).toBe(before.guessed);
    const [{ status }] = (await dataSource.query('SELECT "status" FROM "rounds" WHERE "id" = $1', [
      before.round!.id,
    ])) as [{ status: string }];
    expect(status).toBe('finished');
    expect(after.round).toMatchObject({ status: 'ready' });
  }, 140_000);

  it('makes up for the downtime when the instance checking for it is killed', async () => {
    const four = players.slice(0, 4);
    const table = await playOn(four.map((p, index) => [p, index < 2 ? 1 : 2, kit.first]));
    await guess(table);
    const before = await ledger(table.gameId);
    // Nothing is up: the processes run the timers, and the last heartbeat is a downtime ago.
    await pauseKitTimers();
    const lastBeat = Date.now() - DOWNTIME_MS;
    await redis.set(HEARTBEAT_KEY, String(lastBeat));

    // The first process takes the recovery lock and waits for the game's row: killed there.
    await hold(table.gameId);
    const doomed = await start({ ready: false });
    await blocked();
    const lockGoneAt = Date.now() + (await redis.pttl(RECOVERY_LOCK_KEY));
    expect(lockGoneAt).toBeGreaterThan(Date.now());
    await doomed.kill();
    await release();

    // The next one waits for the dead one's lock to run out, then checks for itself.
    await start({ readyTimeoutMs: RECOVERY_LOCK_MS + 30_000 });
    const readyAt = Date.now();
    const after = await ledger(table.gameId);
    expect(after.teams).toEqual(before.teams);
    expect(after.round).toMatchObject({ id: before.round!.id, status: 'active' });
    // By the time from the last heartbeat before the crash to the check, the wait for the lock included.
    const moved = after.round!.endsAt!.getTime() - before.round!.endsAt!.getTime();
    expect(moved).toBeGreaterThanOrEqual(lockGoneAt - lastBeat - 100);
    expect(moved).toBeLessThanOrEqual(readyAt - lastBeat);
    expect(Number(await redis.get(HEARTBEAT_KEY))).toBeGreaterThan(Date.now() - 5_000);
  }, 150_000);
});
