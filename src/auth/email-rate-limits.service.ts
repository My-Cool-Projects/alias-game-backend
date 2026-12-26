import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import type { Redis } from 'ioredis';

import { hashToken, normalizeEmail, TooManyRequestsException } from '../common/index.js';
import type { AppConfig } from '../config/config.types.js';
import { REDIS_CLIENT } from '../redis/redis.module.js';
import { hitWindow, peekWindow } from '../throttling/fixed-window.js';
import { THROTTLE_KEY_PREFIX } from '../throttling/throttling.constants.js';
import { EMAILS_PER_ADDRESS, SIGN_IN_FAILURES_PER_EMAIL } from './auth.constants.js';

/**
 * Limits per email address, on top of the per-route limits of the guard
 * (which count per client address): guessing one account's password from
 * many addresses, and flooding one mailbox. Keys hold a SHA-256 of the
 * address, not the address. Off with THROTTLE_ENABLED=false.
 *
 * Someone else can use these up for an address (5 wrong passwords, 5
 * emails); the owner then waits out the 15 minute window.
 */
@Injectable()
export class EmailRateLimits {
  private readonly enabled: boolean;

  constructor(
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    @Inject(ConfigService) config: AppConfig,
  ) {
    this.enabled = config.get('THROTTLE_ENABLED', { infer: true });
  }

  /** 429 while the email has had too many failed sign-ins. */
  async assertSignInAllowed(email: string): Promise<void> {
    if (!this.enabled) return;
    const { hits, msToReset } = await peekWindow(this.redis, this.signInKey(email));
    if (hits >= SIGN_IN_FAILURES_PER_EMAIL.limit) {
      throw new TooManyRequestsException(Math.ceil(msToReset / 1000));
    }
  }

  async recordFailedSignIn(email: string): Promise<void> {
    if (!this.enabled) return;
    await hitWindow(this.redis, this.signInKey(email), SIGN_IN_FAILURES_PER_EMAIL.ttl);
  }

  /** After a successful sign-in: the owner knows the password. */
  async clearFailedSignIns(email: string): Promise<void> {
    if (!this.enabled) return;
    await this.redis.del(this.signInKey(email));
  }

  /**
   * Counts an account email to the address; 429 over the limit. Called before
   * the request changes anything, so a refused request sends nothing.
   */
  async consumeEmailTo(address: string): Promise<void> {
    if (!this.enabled) return;
    const { hits, msToReset } = await hitWindow(
      this.redis,
      this.key('emails-to', address),
      EMAILS_PER_ADDRESS.ttl,
    );
    if (hits > EMAILS_PER_ADDRESS.limit) {
      throw new TooManyRequestsException(Math.ceil(msToReset / 1000));
    }
  }

  private signInKey(email: string): string {
    return this.key('sign-in-failures', email);
  }

  private key(kind: string, email: string): string {
    return `${THROTTLE_KEY_PREFIX}${kind}:${hashToken(normalizeEmail(email))}`;
  }
}
