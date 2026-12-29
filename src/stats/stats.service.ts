import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';

import { Queue } from 'bullmq';

import { RECORD_GAME_JOB, recordGameJobId, STATS_QUEUE } from './stats.constants.js';
import { StatsRepository } from './stats.repository.js';
import type { PlayerStats, RecordGameJob } from './stats.types.js';

const NO_STATS: PlayerStats = {
  games: 0,
  wins: 0,
  draws: 0,
  losses: 0,
  wordsGuessed: 0,
  wordsExplained: 0,
  wordsSkipped: 0,
};

/**
 * The players' own statistics. A finished game is recorded in the
 * background (the `stats` queue), so a failure there never holds up the end
 * of the game, and is retried. Every finished game not yet recorded is
 * queued: after a game ends, and on start, for a job lost with an instance
 * between the game's end and its queuing. A game queued twice is one job,
 * and a game is recorded once (its mark, `games.statsRecordedAt`).
 */
@Injectable()
export class StatsService implements OnApplicationBootstrap {
  private readonly logger = new Logger(StatsService.name);

  constructor(
    private readonly stats: StatsRepository,
    @InjectQueue(STATS_QUEUE) private readonly queue: Queue<RecordGameJob>,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    try {
      await this.queueUnrecorded();
    } catch (error) {
      this.logger.error('Could not queue the statistics of finished games', error);
    }
  }

  /** Queues the recording of every finished game whose statistics are not recorded yet. */
  async queueUnrecorded(): Promise<void> {
    const gameIds = await this.stats.findUnrecordedGameIds();
    if (gameIds.length === 0) return;
    await this.queue.addBulk(
      gameIds.map((gameId) => ({
        name: RECORD_GAME_JOB,
        data: { gameId },
        opts: { jobId: recordGameJobId(gameId) },
      })),
    );
  }

  /** Adds the finished game to its players' statistics, once; false when there was nothing to add. */
  async record(gameId: string): Promise<boolean> {
    return await this.stats.record(gameId);
  }

  async findFor(userId: string): Promise<PlayerStats> {
    const found = await this.stats.findByUser(userId);
    if (!found) return { ...NO_STATS };
    const { games, wins, draws, losses, wordsGuessed, wordsExplained, wordsSkipped } = found;
    return { games, wins, draws, losses, wordsGuessed, wordsExplained, wordsSkipped };
  }
}
