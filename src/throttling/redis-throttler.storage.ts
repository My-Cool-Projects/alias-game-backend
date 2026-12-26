import type { ThrottlerStorage } from '@nestjs/throttler';

import type { Redis } from 'ioredis';

import { hitWindow } from './fixed-window.js';
import { THROTTLE_KEY_PREFIX } from './throttling.constants.js';

/**
 * ThrottlerStorage on the shared Redis, so every app instance counts the same
 * requests and the counts survive a restart. Fixed windows (see hitWindow):
 * over the limit, requests are refused until the window ends, so
 * `blockDuration` is not used (the guard passes the window's ttl anyway).
 */
export class RedisThrottlerStorage implements ThrottlerStorage {
  constructor(private readonly redis: Redis) {}

  async increment(key: string, ttl: number, limit: number) {
    // `key` is the guard's SHA-256 of route, throttler and tracker: no user data in Redis keys.
    const { hits, msToReset } = await hitWindow(this.redis, `${THROTTLE_KEY_PREFIX}${key}`, ttl);
    const secondsToReset = Math.ceil(msToReset / 1000);
    const isBlocked = hits > limit;
    return {
      totalHits: hits,
      timeToExpire: secondsToReset,
      isBlocked,
      timeToBlockExpire: isBlocked ? secondsToReset : 0,
    };
  }
}
