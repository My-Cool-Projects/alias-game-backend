import type { RateLimitWindow } from './throttling.types.js';

const MINUTE = 60_000;

/**
 * Request limits, per route and caller: the signed-in user, else the client
 * address. `default` applies to every route without @RateLimit().
 */
export const RATE_LIMITS = {
  default: { limit: 100, ttl: MINUTE },
  /** Sign-in: guessing passwords. */
  signIn: { limit: 10, ttl: 15 * MINUTE },
  /** Routes that send an email: flooding mailboxes. */
  sendsEmail: { limit: 5, ttl: 15 * MINUTE },
  /** Routes that take a token from an email link: guessing tokens. */
  emailLink: { limit: 10, ttl: 15 * MINUTE },
  /** Routes that check the current password of a signed-in user. */
  passwordCheck: { limit: 5, ttl: 15 * MINUTE },
  /** Token refresh: the frontend calls it about every 15 minutes, more after reloads. */
  refresh: { limit: 30, ttl: MINUTE },
} as const satisfies Record<string, RateLimitWindow>;

/** Redis keys of every rate limit counter start with it. */
export const THROTTLE_KEY_PREFIX = 'throttle:';
