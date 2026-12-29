import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';

import { AuthModule } from '../auth/auth.module.js';
import { GameModule } from '../game/game.module.js';
import { MAINTENANCE_JOB_OPTIONS, MAINTENANCE_QUEUE } from './maintenance.constants.js';
import { MaintenanceProcessor } from './maintenance.processor.js';
import { MaintenanceService } from './maintenance.service.js';

/** Clean-up on a schedule, the `maintenance` queue (technical spec, A9): rooms and tokens. */
@Module({
  imports: [
    BullModule.registerQueue({
      name: MAINTENANCE_QUEUE,
      defaultJobOptions: MAINTENANCE_JOB_OPTIONS,
    }),
    // AbandonedRooms: lobbies nobody is online in close.
    GameModule,
    // ExpiredTokens: expired links and refresh token families go.
    AuthModule,
  ],
  providers: [MaintenanceService, MaintenanceProcessor],
})
export class MaintenanceModule {}
