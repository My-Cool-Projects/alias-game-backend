import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { STATS_JOB_OPTIONS, STATS_QUEUE } from './stats.constants.js';
import { StatsController } from './stats.controller.js';
import { StatsProcessor } from './stats.processor.js';
import { StatsRepository } from './stats.repository.js';
import { StatsService } from './stats.service.js';
import { UserStats } from './user-stats.entity.js';

/**
 * The players' own statistics, made up from their finished games in the
 * background, and GET /me/stats. GameModule queues a game when it ends.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([UserStats]),
    BullModule.registerQueue({ name: STATS_QUEUE, defaultJobOptions: STATS_JOB_OPTIONS }),
  ],
  controllers: [StatsController],
  providers: [StatsRepository, StatsService, StatsProcessor],
  exports: [StatsService],
})
export class StatsModule {}
