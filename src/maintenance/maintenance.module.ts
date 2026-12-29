import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';

import { GameModule } from '../game/game.module.js';
import { MAINTENANCE_JOB_OPTIONS, MAINTENANCE_QUEUE } from './maintenance.constants.js';
import { MaintenanceProcessor } from './maintenance.processor.js';
import { MaintenanceService } from './maintenance.service.js';

/** Clean-up on a schedule, the `maintenance` queue (technical spec, A9). */
@Module({
  imports: [
    BullModule.registerQueue({
      name: MAINTENANCE_QUEUE,
      defaultJobOptions: MAINTENANCE_JOB_OPTIONS,
    }),
    // AbandonedRooms: lobbies nobody is online in close.
    GameModule,
  ],
  providers: [MaintenanceService, MaintenanceProcessor],
})
export class MaintenanceModule {}
