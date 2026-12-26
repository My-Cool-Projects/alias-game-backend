import type { RATE_LIMITS } from './throttling.constants.js';

/** At most `limit` requests in a window of `ttl` milliseconds. */
export interface RateLimitWindow {
  limit: number;
  ttl: number;
}

/** A named limit of RATE_LIMITS, for @RateLimit(). */
export type RateLimitName = keyof typeof RATE_LIMITS;

/** The state of a fixed window counter after a hit or a look. */
export interface WindowCount {
  hits: number;
  /** Until the window ends and the count starts again from zero; 0 when nothing is counted. */
  msToReset: number;
}
