import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { UserStats } from './user-stats.entity.js';

/** The players' own statistics, made up from their finished games. */
@Module({
  imports: [TypeOrmModule.forFeature([UserStats])],
})
export class StatsModule {}
