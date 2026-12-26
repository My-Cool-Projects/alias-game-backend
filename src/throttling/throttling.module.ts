import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerModule } from '@nestjs/throttler';

import type { Redis } from 'ioredis';

import { TOO_MANY_REQUESTS_MESSAGE } from '../common/index.js';
import type { AppConfig } from '../config/config.types.js';
import { REDIS_CLIENT } from '../redis/redis.module.js';
import { RedisThrottlerStorage } from './redis-throttler.storage.js';
import { RATE_LIMITS } from './throttling.constants.js';
import { UserThrottlerGuard } from './user-throttler.guard.js';

/**
 * Rate limits on every HTTP route: RATE_LIMITS.default, or the stricter one a
 * route names with @RateLimit(); @SkipThrottle() for the probes. Over the
 * limit: 429 TOO_MANY_REQUESTS with `Retry-After`.
 *
 * Import it after AuthModule: global guards run in module order, and the
 * counter is per user only once authentication has set `request.user`.
 */
@Module({
  imports: [
    ThrottlerModule.forRootAsync({
      inject: [ConfigService, REDIS_CLIENT],
      useFactory: (config: AppConfig, redis: Redis) => {
        const enabled = config.get('THROTTLE_ENABLED', { infer: true });
        return {
          throttlers: [RATE_LIMITS.default],
          storage: new RedisThrottlerStorage(redis),
          skipIf: () => !enabled,
          errorMessage: TOO_MANY_REQUESTS_MESSAGE,
        };
      },
    }),
  ],
  providers: [{ provide: APP_GUARD, useClass: UserThrottlerGuard }],
})
export class ThrottlingModule {}
