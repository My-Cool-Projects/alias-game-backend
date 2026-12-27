import { QueryFailedError } from 'typeorm';

/** PostgreSQL error code of a foreign key violation. */
const FOREIGN_KEY_VIOLATION = '23503';

/**
 * The name of the foreign key a failed query violated, or undefined for any
 * other error: a row that refers to a deleted one, or a delete of a row that
 * others still refer to. Lets services answer 404 or 409 without checking
 * first, which a concurrent request could make stale.
 */
export function foreignKeyViolationConstraint(error: unknown): string | undefined {
  if (!(error instanceof QueryFailedError)) return undefined;
  const driverError = error.driverError as { code?: string; constraint?: string };
  return driverError.code === FOREIGN_KEY_VIOLATION ? driverError.constraint : undefined;
}
