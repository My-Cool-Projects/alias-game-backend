import type { DefaultJobOptions } from 'bullmq';

import { DEFAULT_JOB_OPTIONS } from '../queue/queue.options.js';

/** Records the players' statistics of finished games (technical spec, A9). */
export const STATS_QUEUE = 'stats';
export const RECORD_GAME_JOB = 'record-game';

/** One job per game: queued again while it exists, it is the same job. */
export const recordGameJobId = (gameId: string) => `game-stats-${gameId}`;

/** Five attempts (technical spec, A9); a recording runs at most once per game anyway. */
export const STATS_JOB_OPTIONS: DefaultJobOptions = { ...DEFAULT_JOB_OPTIONS, attempts: 5 };
