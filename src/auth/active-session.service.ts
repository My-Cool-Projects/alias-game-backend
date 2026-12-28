import { randomBytes } from 'node:crypto';

import { Inject, Injectable } from '@nestjs/common';

import { Redis } from 'ioredis';
import { Subject, type Observable } from 'rxjs';

import { REDIS_CLIENT } from '../redis/redis.module.js';
import { AUTH_ERROR_CODES, REFRESH_FAMILY_TTL_MS, SESSION_KEY_PREFIX } from './auth.constants.js';
import { sessionEnded, sessionReplaced } from './auth.errors.js';
import type { SessionRevocation } from './auth.types.js';

// Deletes the key only while it still holds this session's sid, in one step:
// a sign-out must not end a session that a newer sign-in started meanwhile.
const DELETE_IF_EQUAL = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('DEL', KEYS[1])
end
return 0`;

/**
 * One active session per account. Each sign-in gets a random `sid`, kept in
 * Redis and carried by its tokens (the `sid` claim). A new sign-in replaces
 * the value, so every token of the previous session stops working at its
 * next request, not when it expires.
 *
 * Sockets outlive a request: `revoked$` tells the game gateway which
 * sessions ended, so it can close their sockets at once.
 */
@Injectable()
export class ActiveSessionService {
  private readonly revocations = new Subject<SessionRevocation>();

  /** Sessions that ended, after Redis has the change. */
  readonly revoked$: Observable<SessionRevocation> = this.revocations.asObservable();

  constructor(@Inject(REDIS_CLIENT) private readonly redis: Redis) {}

  /** Starts the account's session, replacing the previous one. Returns its sid. */
  async start(userId: string): Promise<string> {
    const sid = randomBytes(16).toString('base64url');
    await this.redis.set(key(userId), sid, 'PX', REFRESH_FAMILY_TTL_MS);
    this.revocations.next({ userId, code: AUTH_ERROR_CODES.sessionReplaced, kept: sid });
    return sid;
  }

  /**
   * Throws SESSION_REPLACED when the account signed in again since, and
   * SESSION_ENDED when it signed out or the session expired.
   */
  async assertCurrent(userId: string, sid: unknown): Promise<void> {
    const current = await this.redis.get(key(userId));
    if (current === null) {
      throw sessionEnded();
    }
    if (typeof sid !== 'string' || sid !== current) {
      throw sessionReplaced();
    }
  }

  /** Ends the session `sid`, unless a newer one has replaced it. */
  async end(userId: string, sid: string): Promise<void> {
    const deleted = await this.redis.eval(DELETE_IF_EQUAL, 1, key(userId), sid);
    // Not deleted: a newer sign-in replaced it, and said so then.
    if (deleted === 1) {
      this.revocations.next({ userId, code: AUTH_ERROR_CODES.sessionEnded });
    }
  }

  /** Ends the account's session, whichever it is (a password reset, a block). */
  async endAll(userId: string): Promise<void> {
    await this.redis.del(key(userId));
    this.revocations.next({ userId, code: AUTH_ERROR_CODES.sessionEnded });
  }
}

function key(userId: string): string {
  return `${SESSION_KEY_PREFIX}${userId}`;
}
