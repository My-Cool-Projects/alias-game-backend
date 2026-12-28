import { setTimeout as sleep } from 'node:timers/promises';

import { QueryFailedError, type DataSource } from 'typeorm';

/** PostgreSQL's SQLSTATE of a deadlock. */
const DEADLOCK_DETECTED = '40P01';
const ATTEMPTS = 8;
/** The pause before the next attempt grows by this much each time. */
const BACKOFF_MS = 50;

/**
 * Runs a cleanup statement such as `TRUNCATE "users" CASCADE` between tests,
 * again when PostgreSQL ends it for a deadlock. A room change of the test
 * before is passed on to the game channel after its response, and the
 * snapshot it reads takes shared locks on the tables TRUNCATE locks
 * exclusively, in another order. Each attempt waits a little longer, so the
 * lookups of the sockets the test left behind can end first.
 */
export async function cleanUp(dataSource: DataSource, sql: string): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await dataSource.query(sql);
      return;
    } catch (error) {
      const code = (error as QueryFailedError & { driverError?: { code?: string } }).driverError
        ?.code;
      if (
        !(error instanceof QueryFailedError) ||
        code !== DEADLOCK_DETECTED ||
        attempt === ATTEMPTS
      ) {
        throw error;
      }
      await sleep(BACKOFF_MS * attempt);
    }
  }
}
