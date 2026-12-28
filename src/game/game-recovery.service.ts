import { randomUUID } from 'node:crypto';

import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';

import type { Redis } from 'ioredis';

import { REDIS_CLIENT } from '../redis/redis.module.js';
import {
  DOWNTIME_ABORT_AFTER_MS,
  DOWNTIME_EXTEND_AFTER_MS,
  HEARTBEAT_INTERVAL_MS,
  HEARTBEAT_KEY,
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
 */
@Injectable()
export class GameRecovery implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(GameRecovery.name);
  private heartbeat: NodeJS.Timeout | undefined;
  private started: Promise<void> | undefined;

  constructor(
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    private readonly game: GameService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.start();
  }

  onModuleDestroy(): void {
    this.stopHeartbeat();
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
   * Under the recovery lock, swaps the last heartbeat for this instance's
   * clock and makes up for the time between them. Public for tests.
   */
  async recover(): Promise<void> {
    const token = randomUUID();
    const locked = await this.redis.set(RECOVERY_LOCK_KEY, token, 'PX', RECOVERY_LOCK_MS, 'NX');
    if (!locked) {
      await this.waitUnlocked();
      return;
    }
    try {
      // Atomic: of instances starting together, only the first sees the stale beat.
      const previous = await this.redis.set(HEARTBEAT_KEY, String(Date.now()), 'GET');
      if (previous === null) {
        this.logger.log('No heartbeat found: queuing the timers of running games again');
        await this.game.recoverAll(null);
        return;
      }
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
    } finally {
      await this.redis.eval(RELEASE_LOCK, 1, RECOVERY_LOCK_KEY, token);
    }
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

  private async beat(): Promise<void> {
    try {
      await this.redis.set(HEARTBEAT_KEY, String(Date.now()));
    } catch (error) {
      this.logger.error('Could not write the heartbeat', error);
    }
  }

  /** Waits while another instance checks (the lock expires on its own if it died). */
  private async waitUnlocked(): Promise<void> {
    while ((await this.redis.exists(RECOVERY_LOCK_KEY)) === 1) await sleep(100);
  }
}
