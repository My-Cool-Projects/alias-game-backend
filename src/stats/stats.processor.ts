import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';

import { Job } from 'bullmq';

import { STATS_QUEUE } from './stats.constants.js';
import { StatsService } from './stats.service.js';
import type { RecordGameJob } from './stats.types.js';

/** Records the players' statistics of a finished game; a retry finds it recorded. */
@Processor(STATS_QUEUE)
export class StatsProcessor extends WorkerHost {
  private readonly logger = new Logger(StatsProcessor.name);

  constructor(private readonly stats: StatsService) {
    super();
  }

  async process(job: Job<RecordGameJob>): Promise<void> {
    await this.stats.record(job.data.gameId);
  }

  @OnWorkerEvent('failed')
  onFailed(job: Job<RecordGameJob> | undefined, error: Error): void {
    if (!job) return;
    const final = job.attemptsMade >= (job.opts.attempts ?? 1);
    const message = `Statistics of game ${job.data.gameId} failed on attempt ${job.attemptsMade}: ${error.name}: ${error.message}`;
    if (final) this.logger.error(`${message}; giving up`);
    else this.logger.warn(message);
  }
}
