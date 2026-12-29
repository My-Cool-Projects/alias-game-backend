import { PasswordHasher } from '@nestjs/authentication';
import { getQueueToken } from '@nestjs/bullmq';

import type { Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import type { Socket } from 'socket.io-client';
import { DataSource } from 'typeorm';

import { GameRecovery } from './../src/game/game-recovery.service.js';
import {
  GAME_PAUSE_JOB,
  HEARTBEAT_KEY,
  INSTANCE_STALE_AFTER_MS,
  INSTANCES_KEY,
  RECOVERY_LOCK_KEY,
  ROUND_END_JOB,
  ROUND_TIMERS_QUEUE,
  roundEndJobId,
} from './../src/game/game.constants.js';
import { GameService } from './../src/game/game.service.js';
import type { GameEnded, GameState, RoomState } from './../src/game/game.types.js';
import { REDIS_CLIENT } from './../src/redis/redis.module.js';
import { cleanUp } from './support/database.js';
import { startGameRoom, timerJob, type GameRoomKit, type Player } from './support/game-room.js';
import { eventually, send, sleep, startApp, stateWhere, waitFor } from './support/game-socket.js';

// Server restarts (game rules, section 13): an instance that starts after
// every instance was down moves the running games' deadlines forward by the
// downtime, or ends the games after 10 minutes; a stopping instance tells its
// sockets and closes them. Two instances share PostgreSQL and Redis; their
// heartbeats are stopped, so a test sets the last one itself.
describe('Game recovery (e2e)', () => {
  let kit: GameRoomKit;
  let dataSource: DataSource;
  let queue: Queue;
  let redis: Redis;
  let players: Player[];

  interface Game {
    code: string;
    gameId: string;
    socketOf: Map<string, Socket>;
    state: GameState;
  }

  const gameStateWhere = (socket: Socket, check: (state: GameState) => boolean) =>
    new Promise<GameState>((resolve) => {
      const listener = (state: GameState) => {
        if (!check(state)) return;
        socket.off('game:state', listener);
        resolve(state);
      };
      socket.on('game:state', listener);
    });

  /** A started game, Alice and Bob against Carol and Dave, its round running when asked. */
  const startGame = async ({ running = true } = {}): Promise<Game> => {
    const [alice, bob, carol, dave] = players as [Player, Player, Player, Player];
    const { code, socketOf } = await kit.lobby([
      [alice, 1],
      [bob, 1],
      [carol, 2],
      [dave, 2],
    ]);
    const host = socketOf.get(alice.id)!;
    const started = waitFor<GameState>(host, 'game:state');
    expect(await send(host, 'game:start', { code })).toEqual({ ok: true });
    let state = await started;
    if (running) {
      const active = gameStateWhere(host, (next) => next.round?.status === 'active');
      expect(await send(socketOf.get(state.round!.explainerId)!, 'round:start', { code })).toEqual({
        ok: true,
      });
      state = await active;
    }
    const [{ id: gameId }] = (await dataSource.query(
      `SELECT g."id" FROM "games" g JOIN "rooms" r ON r."id" = g."roomId" WHERE r."code" = $1`,
      [code],
    )) as [{ id: string }];
    return { code, gameId, socketOf, state };
  };

  const gameRow = async (gameId: string) =>
    (
      (await dataSource.query('SELECT * FROM "games" WHERE "id" = $1', [gameId])) as Record<
        string,
        unknown
      >[]
    )[0]!;

  const openRound = async (gameId: string) =>
    (
      (await dataSource.query(
        `SELECT * FROM "rounds" WHERE "gameId" = $1 AND "status" IN ('ready', 'active', 'paused')`,
        [gameId],
      )) as Record<string, unknown>[]
    )[0]!;

  /** The last heartbeat was so long ago: nobody has been up since. */
  const downFor = async (ms: number) => {
    await redis.set(HEARTBEAT_KEY, String(Date.now() - ms));
  };

  const recovery = () => kit.first.app.get(GameRecovery);
  const msBetween = (later: unknown, earlier: unknown) =>
    new Date(later as Date).getTime() - new Date(earlier as Date).getTime();

  beforeAll(async () => {
    kit = await startGameRoom(['Cat', 'Dog', 'Owl', 'Fox', 'Bee', 'Ant']);
    dataSource = kit.dataSource;
    queue = kit.first.app.get<Queue>(getQueueToken(ROUND_TIMERS_QUEUE));
    redis = kit.first.app.get<Redis>(REDIS_CLIENT);
    for (const instance of [kit.first, kit.second]) instance.app.get(GameRecovery).stopHeartbeat();
  });

  beforeEach(async () => {
    await queue.obliterate({ force: true });
    await redis.del(RECOVERY_LOCK_KEY, INSTANCES_KEY);
    await cleanUp(dataSource, 'TRUNCATE "users" CASCADE');
    players = [];
    for (const nickname of ['Alice', 'Bob', 'Carol', 'Dave']) {
      players.push(await kit.insertPlayer(nickname));
    }
  });

  afterEach(() => {
    kit.disconnectAll();
  });

  afterAll(async () => {
    await kit.close();
  });

  describe('a downtime over 10 seconds', () => {
    it('moves the running round deadline forward by it, with its timer', async () => {
      const game = await startGame();
      const before = await openRound(game.gameId);
      const watcher = game.socketOf.values().next().value!;
      const moved = gameStateWhere(watcher, (state) => state.version > game.state.version);
      await downFor(60_000);

      await recovery().recover();

      const after = await openRound(game.gameId);
      const shift = msBetween(after.endsAt, before.endsAt);
      expect(shift).toBeGreaterThanOrEqual(60_000);
      expect(shift).toBeLessThan(62_000);
      expect((await moved).round!.endsAt).toBe((after.endsAt as Date).toISOString());
      const timer = (await timerJob(queue, ROUND_END_JOB, after.id as string))!;
      expect(timer.id).toBe(roundEndJobId(after.id as string, after.endsAt as Date));
      expect(await timer.getState()).toBe('delayed');
      // The heartbeat is this instance's now: a second check finds no downtime.
      await recovery().recover();
      expect((await openRound(game.gameId)).endsAt).toEqual(after.endsAt);
    });

    it('moves the end of a pause, and keeps the frozen time of its round', async () => {
      const game = await startGame();
      const watcher = game.socketOf.get(players[0]!.id)!;
      const paused = gameStateWhere(watcher, (state) => state.status === 'paused');
      const guesser = players.slice(2).find((p) => p.id !== game.state.round!.explainerId)!;
      // A player of the other team than the watcher's goes.
      const gone = game.state.players.find((p) => p.teamNo === 2 && p.userId === guesser.id)!;
      game.socketOf.get(gone.userId)!.disconnect();
      await paused;
      const before = await gameRow(game.gameId);
      const frozen = await openRound(game.gameId);
      await downFor(60_000);

      await recovery().recover();

      const after = await gameRow(game.gameId);
      expect(msBetween(after.pausedUntil, before.pausedUntil)).toBeGreaterThanOrEqual(60_000);
      expect(await openRound(game.gameId)).toMatchObject({
        status: 'paused',
        remainingMs: frozen.remainingMs,
        endsAt: null,
      });
      const timer = (await timerJob(queue, GAME_PAUSE_JOB, game.gameId))!;
      expect(timer.id).toBe(
        `${GAME_PAUSE_JOB}-${game.gameId}-${(after.pausedUntil as Date).getTime()}`,
      );
    });

    it('leaves a deadline that had passed before the downtime', async () => {
      const game = await startGame();
      await dataSource.query(
        `UPDATE "rounds" SET "endsAt" = now() - interval '2 minutes' WHERE "gameId" = $1`,
        [game.gameId],
      );
      const before = await openRound(game.gameId);
      await downFor(60_000);

      await recovery().recover();

      expect((await openRound(game.gameId)).endsAt).toEqual(before.endsAt);
    });

    it('holds the recovery lock while it moves the deadlines, so timers wait', async () => {
      await startGame();
      const game = kit.first.app.get(GameService);
      const recoverAll = game.recoverAll.bind(game);
      let held: number | undefined;
      const spy = vi.spyOn(game, 'recoverAll').mockImplementation(async (...args) => {
        held = await redis.exists(RECOVERY_LOCK_KEY);
        await recoverAll(...args);
      });
      await downFor(60_000);

      try {
        await recovery().recover();
      } finally {
        spy.mockRestore();
      }

      expect(held).toBe(1);
      expect(await redis.exists(RECOVERY_LOCK_KEY)).toBe(0);
    });

    it('is made up for once when instances start together', async () => {
      const game = await startGame();
      const before = await openRound(game.gameId);
      await downFor(60_000);

      await Promise.all([recovery().recover(), kit.second.app.get(GameRecovery).recover()]);

      const shift = msBetween((await openRound(game.gameId)).endsAt, before.endsAt);
      expect(shift).toBeGreaterThanOrEqual(60_000);
      expect(shift).toBeLessThan(62_000);
    });

    it('is checked by an instance on its start', async () => {
      const game = await startGame();
      const before = await openRound(game.gameId);
      const watcher = game.socketOf.values().next().value!;
      const moved = gameStateWhere(watcher, (state) => state.version > game.state.version);
      await downFor(60_000);

      const third = await startApp(new PasswordHasher({ logN: 10 }));
      try {
        // Sent before the instance closes.
        await moved;
        const shift = msBetween((await openRound(game.gameId)).endsAt, before.endsAt);
        expect(shift).toBeGreaterThanOrEqual(60_000);
      } finally {
        await third.app.close();
      }
    });
  });

  it('changes nothing for a short downtime, and queues the timers again', async () => {
    const game = await startGame();
    const before = await openRound(game.gameId);
    await queue.obliterate({ force: true });
    await downFor(5_000);

    await recovery().recover();

    const after = await openRound(game.gameId);
    expect(after.endsAt).toEqual(before.endsAt);
    expect(await gameRow(game.gameId)).toMatchObject({ version: Number(game.state.version) });
    const timer = (await timerJob(queue, ROUND_END_JOB, after.id as string))!;
    expect(timer.id).toBe(roundEndJobId(after.id as string, after.endsAt as Date));
  });

  it('ends the running games without a winner after a downtime over 10 minutes', async () => {
    const game = await startGame();
    const watcher = game.socketOf.values().next().value!;
    const ended = waitFor<GameEnded>(watcher, 'game:ended');
    const lobby = stateWhere(watcher, (state: RoomState) => state.status === 'lobby');
    await downFor(11 * 60_000);

    await recovery().recover();

    expect(await ended).toEqual({
      code: game.code,
      reason: 'interrupted',
      winnerTeam: null,
      teams: [
        { teamNo: 1, score: 0 },
        { teamNo: 2, score: 0 },
      ],
    });
    await lobby;
    expect(await gameRow(game.gameId)).toMatchObject({ status: 'aborted', winnerTeam: null });
  });

  it('holds the timers while a check runs', async () => {
    const game = await startGame();
    const { id } = await openRound(game.gameId);
    await dataSource.query(
      `UPDATE "rounds" SET "endsAt" = now() - interval '1 second' WHERE "id" = $1`,
      [id],
    );
    await redis.set(RECOVERY_LOCK_KEY, 'another instance', 'PX', 10_000);
    const job = (await timerJob(queue, ROUND_END_JOB, id as string))!;

    await job.promote();
    await sleep(500);

    expect(await openRound(game.gameId)).toMatchObject({ id, status: 'active' });
    await redis.del(RECOVERY_LOCK_KEY);
    expect(
      await eventually(
        async () =>
          (await dataSource.query('SELECT "status" FROM "rounds" WHERE "id" = $1', [id])) as {
            status: string;
          }[],
        (rows) => rows[0]?.status === 'finished',
      ),
    ).toEqual([{ status: 'finished' }]);
  });

  it('tells the sockets of a stopping instance, then closes them', async () => {
    const third = await startApp(new PasswordHasher({ logN: 10 }));
    let closed = false;
    try {
      const socket = await kit.connect(players[0]!, third);
      const restarting = waitFor(socket, 'server:restarting');
      const disconnected = waitFor<string>(socket, 'disconnect');

      const closing = third.app.close();
      closed = true;

      expect(await restarting).toEqual({});
      // Not 'io server disconnect': the client is to reconnect by itself.
      expect(await disconnected).toBe('transport close');
      await closing;
    } finally {
      if (!closed) await third.app.close();
    }
  });

  describe('the instance registry', () => {
    /** An entry of an instance whose last heartbeat was so long ago, on Redis's clock. */
    const ghost = async (id: string, ms: number) => {
      const [seconds, micros] = await redis.time();
      await redis.hset(
        INSTANCES_KEY,
        id,
        String(Number(seconds) * 1_000 + Math.floor(Number(micros) / 1_000) - ms),
      );
    };

    it('keeps an entry of every instance, and has a stale one removed and reported once', async () => {
      const lost: number[] = [];
      const subscriptions = [kit.first, kit.second].map((instance) =>
        instance.app.get(GameRecovery).instancesLost$.subscribe((ms) => lost.push(ms)),
      );
      await ghost('fresh', 1_000);
      await ghost('dead', INSTANCE_STALE_AFTER_MS + 1_000);

      try {
        await Promise.all([recovery().beat(), kit.second.app.get(GameRecovery).beat()]);
      } finally {
        subscriptions.forEach((subscription) => subscription.unsubscribe());
      }

      expect(lost).toHaveLength(1);
      expect(lost[0]).toBeGreaterThan(0);
      expect(lost[0]).toBeLessThanOrEqual(INSTANCE_STALE_AFTER_MS + 2_000);
      const entries = Object.keys(await redis.hgetall(INSTANCES_KEY));
      expect(entries).toHaveLength(3);
      expect(entries).toContain('fresh');
      expect(entries).not.toContain('dead');
    });

    it('has every running game checked when an instance is gone with its sockets', async () => {
      const game = await startGame();
      const explainerId = game.state.round!.explainerId;
      const third = await startApp(new PasswordHasher({ logN: 10 }));
      let closed = false;
      try {
        // The explainer's only socket is on an instance that stops: it checks
        // nothing on its way out, and the client does not come back.
        await kit.connect(
          players.find((p) => p.id === explainerId)!,
          third,
        );
        game.socketOf.get(explainerId)!.disconnect();
        await sleep(500);
        await third.app.close();
        closed = true;
        await sleep(500);
        expect(await gameRow(game.gameId)).toMatchObject({ status: 'active' });
        const watcher = [...game.socketOf].find(([id]) => id !== explainerId)![1];
        const paused = gameStateWhere(watcher, (state) => state.status === 'paused');

        await ghost('third', INSTANCE_STALE_AFTER_MS + 1_000);
        await recovery().beat();

        // Two on two: the explainer's team is short, so the game pauses.
        await paused;
        expect(await gameRow(game.gameId)).toMatchObject({ status: 'paused' });
      } finally {
        if (!closed) await third.app.close();
      }
    });
  });
});
