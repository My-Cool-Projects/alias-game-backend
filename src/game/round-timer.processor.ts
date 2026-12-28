import { Processor, WorkerHost } from '@nestjs/bullmq';

import { DelayedError, Job, UnrecoverableError } from 'bullmq';

import { ROUND_END_JOB, ROUND_TIMERS_QUEUE } from './game.constants.js';
import { GameService } from './game.service.js';
import type { RoundEndJob } from './game.types.js';

/**
 * Runs the round timers. A job may run early (the app's clock is not the
 * database's) or twice (a retry): GameService ends a round only once, and only
 * at its deadline by the database's clock; an early job waits again.
 */
@Processor(ROUND_TIMERS_QUEUE)
export class RoundTimerProcessor extends WorkerHost {
  constructor(private readonly game: GameService) {
    super();
  }

  async process(job: Job<RoundEndJob>, token?: string): Promise<void> {
    if (job.name !== ROUND_END_JOB) {
      throw new UnrecoverableError(`Unknown round timer "${job.name}"`);
    }
    const { notBefore } = await this.game.endRound(job.data.roundId);
    if (notBefore) {
      await job.moveToDelayed(notBefore.getTime(), token);
      throw new DelayedError();
    }
  }
}
