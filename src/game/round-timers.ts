import { InjectQueue } from '@nestjs/bullmq';
import { Injectable } from '@nestjs/common';

import { Queue } from 'bullmq';

import { ROUND_END_JOB, ROUND_TIMERS_QUEUE, roundEndJobId } from './game.constants.js';
import type { RoundEndJob } from './game.types.js';

/**
 * The timers of rounds, as BullMQ delayed jobs: every instance may run them,
 * and they survive a restart. A round has one round-end job: adding it again
 * changes nothing, and the job checks the round's deadline itself.
 */
@Injectable()
export class RoundTimers {
  constructor(@InjectQueue(ROUND_TIMERS_QUEUE) private readonly queue: Queue<RoundEndJob>) {}

  /** Ends the round at its deadline. */
  async scheduleEnd(roundId: string, endsAt: Date): Promise<void> {
    await this.queue.add(
      ROUND_END_JOB,
      { roundId },
      { jobId: roundEndJobId(roundId), delay: Math.max(0, endsAt.getTime() - Date.now()) },
    );
  }
}
