import { InjectQueue } from '@nestjs/bullmq';
import { Injectable } from '@nestjs/common';

import { Queue } from 'bullmq';

import {
  EXPLAINER_AWAY_JOB,
  explainerAwayJobId,
  GAME_PAUSE_JOB,
  gamePauseJobId,
  ROUND_END_JOB,
  ROUND_TIMERS_QUEUE,
  roundEndJobId,
} from './game.constants.js';
import type { GamePauseJob, RoundEndJob } from './game.types.js';

/**
 * The timers of a game, as BullMQ delayed jobs: every instance may run them,
 * and they survive a restart. Each deadline has one job: adding it again
 * changes nothing, and the job checks the deadline in the database itself, so
 * a job whose deadline moved or was dropped changes nothing.
 */
@Injectable()
export class RoundTimers {
  constructor(
    @InjectQueue(ROUND_TIMERS_QUEUE) private readonly queue: Queue<RoundEndJob | GamePauseJob>,
  ) {}

  /** Ends the round at its deadline. */
  async scheduleEnd(roundId: string, endsAt: Date): Promise<void> {
    await this.add(ROUND_END_JOB, { roundId }, roundEndJobId(roundId, endsAt), endsAt);
  }

  /** Aborts the open round when its explainer has not come back by then. */
  async scheduleExplainerAway(roundId: string, until: Date): Promise<void> {
    await this.add(EXPLAINER_AWAY_JOB, { roundId }, explainerAwayJobId(roundId, until), until);
  }

  /** Ends the paused game without a winner when its pause runs out. */
  async schedulePauseEnd(gameId: string, until: Date): Promise<void> {
    await this.add(GAME_PAUSE_JOB, { gameId }, gamePauseJobId(gameId, until), until);
  }

  private async add(
    name: string,
    data: RoundEndJob | GamePauseJob,
    jobId: string,
    at: Date,
  ): Promise<void> {
    await this.queue.add(name, data, { jobId, delay: Math.max(0, at.getTime() - Date.now()) });
  }
}
