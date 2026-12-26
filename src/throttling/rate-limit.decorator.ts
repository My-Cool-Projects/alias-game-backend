import { applyDecorators } from '@nestjs/common';
import { ApiTooManyRequestsResponse } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';

import { ErrorResponseDto } from '../common/index.js';
import { RATE_LIMITS } from './throttling.constants.js';
import type { RateLimitName } from './throttling.types.js';

/**
 * Replaces the default limit of a route with a stricter one of RATE_LIMITS,
 * counted for this route alone, and documents the 429.
 */
export const RateLimit = (name: RateLimitName) => {
  const { limit, ttl } = RATE_LIMITS[name];
  return applyDecorators(
    Throttle({ default: { limit, ttl } }),
    ApiTooManyRequestsResponse({
      type: ErrorResponseDto,
      description:
        `code TOO_MANY_REQUESTS: more than ${limit} requests in ${ttl / 60_000} min from this ` +
        'user, or this address when signed out. The `Retry-After` header says in how many ' +
        'seconds to try again.',
    }),
  );
};
