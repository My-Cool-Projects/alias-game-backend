import { Module, ValidationPipe } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_PIPE } from '@nestjs/core';

import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';
import { AuthModule } from './auth/auth.module.js';
import { ChatModule } from './chat/chat.module.js';
import { validationExceptionFactory } from './common/index.js';
import { validate } from './config/env.validation.js';
import { DatabaseModule } from './database/database.module.js';
import { EmailModule } from './email/email.module.js';
import { GameModule } from './game/game.module.js';
import { HealthModule } from './health/health.module.js';
import { LoggingModule } from './logging/logging.module.js';
import { MaintenanceModule } from './maintenance/maintenance.module.js';
import { QueueModule } from './queue/queue.module.js';
import { RedisModule } from './redis/redis.module.js';
import { RoomsModule } from './rooms/rooms.module.js';
import { StatsModule } from './stats/stats.module.js';
import { ThrottlingModule } from './throttling/throttling.module.js';
import { UsersModule } from './users/users.module.js';
import { WordsModule } from './words/words.module.js';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      cache: true,
      validate,
    }),
    LoggingModule,
    DatabaseModule,
    RedisModule,
    QueueModule,
    EmailModule,
    HealthModule,
    UsersModule,
    AuthModule,
    // After AuthModule: limits count per signed-in user (see ThrottlingModule).
    ThrottlingModule,
    WordsModule,
    RoomsModule,
    GameModule,
    ChatModule,
    StatsModule,
    MaintenanceModule,
  ],
  controllers: [AppController],
  providers: [
    AppService,
    {
      // Registered as a provider (not app.useGlobalPipes) so it also applies in e2e tests.
      provide: APP_PIPE,
      useValue: new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
        // Keep submitted values (passwords included) out of ValidationError objects.
        validationError: { target: false, value: false },
        exceptionFactory: validationExceptionFactory,
      }),
    },
  ],
})
export class AppModule {}
