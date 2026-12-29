import type { DefaultJobOptions } from 'bullmq';

import { DEFAULT_JOB_OPTIONS } from '../queue/queue.options.js';

/** Clean-up on a schedule (technical spec, A9). */
export const MAINTENANCE_QUEUE = 'maintenance';
export const CLEAN_UP_JOB = 'clean-up';
/** One schedule for every instance: BullMQ keeps it in Redis under this id. */
export const CLEAN_UP_SCHEDULER_ID = 'maintenance-clean-up';

/** How often the clean-up runs (decision of 29.12.2026). */
export const CLEAN_UP_EVERY_MS = 5 * 60 * 1000;

/** No retries: the next run, CLEAN_UP_EVERY_MS later, does the same work. */
export const MAINTENANCE_JOB_OPTIONS: DefaultJobOptions = { ...DEFAULT_JOB_OPTIONS, attempts: 1 };
