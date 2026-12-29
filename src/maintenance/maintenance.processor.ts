import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';

import { Job } from 'bullmq';

import { MAINTENANCE_QUEUE } from './maintenance.constants.js';
import { MaintenanceService } from './maintenance.service.js';

/** Runs the scheduled clean-up; a failed run waits for the next one. */
@Processor(MAINTENANCE_QUEUE)
export class MaintenanceProcessor extends WorkerHost {
  private readonly logger = new Logger(MaintenanceProcessor.name);

  constructor(private readonly maintenance: MaintenanceService) {
    super();
  }

  async process(): Promise<void> {
    await this.maintenance.cleanUp();
  }

  @OnWorkerEvent('failed')
  onFailed(job: Job | undefined, error: Error): void {
    this.logger.error(`Maintenance ${job?.name ?? 'job'} failed: ${error.name}: ${error.message}`);
  }
}
