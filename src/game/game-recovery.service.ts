import { randomUUID } from 'node:crypto';

import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';

import type { Redis } from 'ioredis';
import { Subject, type Observable } from 'rxjs';

import { REDIS_CLIENT } from '../redis/redis.module.js';
import {
  DOWNTIME_ABORT_AFTER_MS,
  DOWNTIME_EXTEND_AFTER_MS,
  HEARTBEAT_INTERVAL_MS,
  HEARTBEAT_KEY,
  INSTANCE_STALE_AFTER_MS,
  INSTANCES_KEY,
  RECOVERY_LOCK_KEY,
  RECOVERY_LOCK_MS,
} from './game.constants.js';
import { GameService } from './game.service.js';

/** Deletes the lock only while this instance still holds it. */
const RELEASE_LOCK = `if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) end return 0`;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Makes up for a server downtime (game rules, section 13; decisions of
 * 28.12.2026). Every instance writes a heartbeat to Redis; an instance that
 * starts after the last heartbeat went stale knows nobody was up meanwhile:
 *
 * - downtime over DOWNTIME_EXTEND_AFTER_MS: the running games' deadlines move
 *   forward by it;
 * - over DOWNTIME_ABORT_AFTER_MS: the running games end without a winner;
 * - either way the timers of their deadlines are queued again.
 *
 * A rolling restart keeps a heartbeat fresh and changes nothing. One instance
 * checks at a time, under a Redis lock; the game's timers wait for it, so a
 * deadline passed during the downtime is moved before it ends a round.
 *
 * Each instance also keeps an entry of its own in a registry (INSTANCES_KEY):
 * an instance that dies unseen (SIGKILL, a lost host) takes its sockets with
 * it, and no disconnect tells the others. The instance that finds its entry
 * stale removes it and reports it (`instancesLost$`), so who is connected is
 * checked in every running game. A stopping instance leaves its entry too:
 * the presence checks of its sockets are left to the others.
 */
@Injectable()
export class GameRecovery implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(GameRecovery.name);
  private heartbeat: NodeJS.Timeout | undefined;
  private started: Promise<void> | undefined;
  private readonly startedAt = Date.now();
  private readonly instanceId = randomUUID();
  private readonly lost = new Subject<number>();

  /**
   * An instance died unseen: how long its sockets have been gone (ms), as far
   * as this instance could have seen them come back elsewhere.
   */
  readonly instancesLost$: Observable<number> = this.lost.asObservable();

  constructor(
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    private readonly game: GameService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.start();
  }

  onModuleDestroy(): void {
    this.stopHeartbeat();
    this.lost.complete();
  }

  /** Checks for a downtime once, then keeps the heartbeat. */
  start(): Promise<void> {
    this.started ??= this.checkThenBeat();
    return this.started;
  }

  /**
   * Resolves when no instance is checking for a downtime: the game's timers
   * wait for it before they act.
   */
  async whenReady(): Promise<void> {
    await this.start();
    await this.waitUnlocked();
  }

  /** Stops writing the heartbeat (shutdown; tests). */
  stopHeartbeat(): void {
    clearInterval(this.heartbeat);
    this.heartbeat = undefined;
  }

  /**
   * Under the recovery lock, makes up for the time since the last heartbeat,
   * then writes a fresh one. Public for tests.
   *
   * The heartbeat is written only once the games are recovered: an instance
   * killed while it holds the lock leaves the stale one, and the instance that
   * waited for its lock to run out checks again for itself. One that finds the
   * heartbeat fresh once the lock is gone has nothing to do.
   */
  async recover(): Promise<void> {
    for (;;) {
      const token = randomUUID();
      const locked = await this.redis.set(RECOVERY_LOCK_KEY, token, 'PX', RECOVERY_LOCK_MS, 'NX');
      if (locked) {
        try {
          await this.recoverLocked();
        } finally {
          await this.redis.eval(RELEASE_LOCK, 1, RECOVERY_LOCK_KEY, token);
        }
        return;
      }
      await this.waitUnlocked();
      if (!(await this.isStale())) return;
      this.logger.warn('The instance checking for a downtime did not finish: checking again');
    }
  }

  /** Only the holder of the lock reads the stale heartbeat: instances starting together wait. */
  private async recoverLocked(): Promise<void> {
    const previous = await this.redis.get(HEARTBEAT_KEY);
    if (previous === null) {
      this.logger.log('No heartbeat found: queuing the timers of running games again');
      await this.game.recoverAll(null);
    } else {
      const since = new Date(Number(previous));
      const ms = Date.now() - since.getTime();
      if (ms > DOWNTIME_ABORT_AFTER_MS) {
        this.logger.warn(`The server was down for ${ms} ms: ending the running games`);
        await this.game.recoverAll(null, true);
      } else if (ms > DOWNTIME_EXTEND_AFTER_MS) {
        this.logger.warn(`The server was down for ${ms} ms: moving the game deadlines`);
        await this.game.recoverAll({ ms, since });
      } else {
        await this.game.recoverAll(null);
      }
    }
    await this.redis.set(HEARTBEAT_KEY, String(Date.now()));
  }

  /** No heartbeat, or one older than a downtime that is made up for. */
  private async isStale(): Promise<boolean> {
    const beat = await this.redis.get(HEARTBEAT_KEY);
    return beat === null || Date.now() - Number(beat) > DOWNTIME_EXTEND_AFTER_MS;
  }

  private async checkThenBeat(): Promise<void> {
    try {
      await this.recover();
    } catch (error) {
      this.logger.error('Could not check for a server downtime', error);
    }
    await this.beat();
    this.heartbeat = setInterval(() => void this.beat(), HEARTBEAT_INTERVAL_MS);
    this.heartbeat.unref();
  }

  /** Writes both heartbeats and reports the instances found gone. Public for tests. */
  async beat(): Promise<void> {
    try {
      await this.redis.set(HEARTBEAT_KEY, String(Date.now()));
      const ages = await this.beatRegistry();
      if (ages.length === 0) return;
      // Sockets could come back to this instance only once it was up.
      const goneForMs = Math.min(...ages, Date.now() - this.startedAt);
      this.logger.warn(
        `${ages.length} instance(s) stopped writing a heartbeat: checking the running games`,
      );
      this.lost.next(goneForMs);
    } catch (error) {
      this.logger.error('Could not write the heartbeat', error);
    }
  }

  /**
   * Writes this instance's entry in the registry, on Redis's clock (so the
   * hosts' clocks do not matter), and removes the stale entries: the ages
   * (ms) of those this instance removed. ZREM answers 1 to one caller only,
   * so each stale entry is reported by one instance. An instance that beats
   * late, between the read and the removal, loses its fresh entry: it writes
   * it again on its next beat, and the extra presence checks change nothing.
   */
  private async beatRegistry(): Promise<number[]> {
    const [seconds, micros] = await this.redis.time();
    const now = Number(seconds) * 1_000 + Math.floor(Number(micros) / 1_000);
    await this.redis.zadd(INSTANCES_KEY, now, this.instanceId);
    const stale = await this.redis.zrangebyscore(
      INSTANCES_KEY,
      '-inf',
      `(${now - INSTANCE_STALE_AFTER_MS}`,
      'WITHSCORES',
    );
    const ages: number[] = [];
    for (let index = 0; index < stale.length; index += 2) {
      if ((await this.redis.zrem(INSTANCES_KEY, stale[index]!)) === 1) {
        ages.push(now - Number(stale[index + 1]));
      }
    }
    return ages;
  }

  /** Waits while another instance checks (the lock expires on its own if it died). */
  private async waitUnlocked(): Promise<void> {
    while ((await this.redis.exists(RECOVERY_LOCK_KEY)) === 1) await sleep(100);
  }
}
