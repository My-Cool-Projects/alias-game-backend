import { Processor, WorkerHost } from '@nestjs/bullmq';

import { DelayedError, Job, UnrecoverableError } from 'bullmq';

import { GameRecovery } from './game-recovery.service.js';
import {
  EXPLAINER_AWAY_JOB,
  GAME_PAUSE_JOB,
  ROUND_END_JOB,
  ROUND_TIMERS_QUEUE,
} from './game.constants.js';
import { GameService } from './game.service.js';
import type { GamePauseJob, RoundEndJob } from './game.types.js';

/**
 * Runs the game's timers: a round's deadline, an explainer's time to come
 * back, a pause's end. A job may run early (the app's clock is not the
 * database's) or twice (a retry): GameService acts once, and only at the
 * deadline by the database's clock; an early job waits again. Jobs wait for
 * the downtime check of a start.
 */
@Processor(ROUND_TIMERS_QUEUE)
export class RoundTimerProcessor extends WorkerHost {
  constructor(
    private readonly game: GameService,
    private readonly recovery: GameRecovery,
  ) {
    super();
  }

  async process(job: Job<RoundEndJob | GamePauseJob>, token?: string): Promise<void> {
    // A deadline passed while the server was down moves first (GameRecovery).
    await this.recovery.whenReady();
    const { notBefore } = await this.run(job);
    if (notBefore) {
      await job.moveToDelayed(notBefore.getTime(), token);
      throw new DelayedError();
    }
  }

  private async run(job: Job<RoundEndJob | GamePauseJob>): Promise<{ notBefore?: Date }> {
    switch (job.name) {
      case ROUND_END_JOB:
        return await this.game.endRound((job.data as RoundEndJob).roundId);
      case EXPLAINER_AWAY_JOB:
        return await this.game.dropAwayExplainer((job.data as RoundEndJob).roundId);
      case GAME_PAUSE_JOB:
        return await this.game.endPause((job.data as GamePauseJob).gameId);
      default:
        throw new UnrecoverableError(`Unknown round timer "${job.name}"`);
    }
  }
}
