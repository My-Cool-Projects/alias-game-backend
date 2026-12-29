import { InjectQueue } from '@nestjs/bullmq';
import { Inject, Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { Queue } from 'bullmq';

import type { AppConfig } from '../config/config.types.js';
import { AbandonedRooms } from '../game/abandoned-rooms.js';
import {
  CLEAN_UP_EVERY_MS,
  CLEAN_UP_JOB,
  CLEAN_UP_SCHEDULER_ID,
  MAINTENANCE_QUEUE,
} from './maintenance.constants.js';

/**
 * The clean-up the `maintenance` queue runs every CLEAN_UP_EVERY_MS: lobbies
 * nobody is online in close. The schedule is a BullMQ job scheduler, one
 * for all instances, so a run happens once whatever the number of instances;
 * each instance sets it on start, with MAINTENANCE_JOBS_ENABLED, and removes
 * it without.
 */
@Injectable()
export class MaintenanceService implements OnApplicationBootstrap {
  private readonly logger = new Logger(MaintenanceService.name);
  private readonly enabled: boolean;

  constructor(
    private readonly abandonedRooms: AbandonedRooms,
    @InjectQueue(MAINTENANCE_QUEUE) private readonly queue: Queue,
    @Inject(ConfigService) config: AppConfig,
  ) {
    this.enabled = config.get('MAINTENANCE_JOBS_ENABLED', { infer: true });
  }

  async onApplicationBootstrap(): Promise<void> {
    try {
      if (this.enabled) {
        await this.queue.upsertJobScheduler(
          CLEAN_UP_SCHEDULER_ID,
          { every: CLEAN_UP_EVERY_MS },
          { name: CLEAN_UP_JOB },
        );
      } else {
        await this.queue.removeJobScheduler(CLEAN_UP_SCHEDULER_ID);
      }
    } catch (error) {
      this.logger.error('Could not set the maintenance schedule', error);
    }
  }

  /** One clean-up run. */
  async cleanUp(): Promise<void> {
    await this.abandonedRooms.closeAbandoned();
  }
}
