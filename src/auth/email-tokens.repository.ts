import { Injectable } from '@nestjs/common';

import { EntityManager, IsNull } from 'typeorm';

import { generateToken, hashToken, normalizeEmail } from '../common/index.js';
import type { EmailTokenPurpose, IssuedEmailToken } from './auth.types.js';
import { EmailToken } from './email-token.entity.js';

/** Queries on email_tokens. Methods take the transaction's EntityManager. */
@Injectable()
export class EmailTokensRepository {
  /**
   * Issues a new token for `purpose` and deletes the user's unused ones for the
   * same purpose, so only the latest link works. `newEmail` goes with
   * emailChange, and only with it.
   */
  async issue(
    manager: EntityManager,
    userId: string,
    purpose: EmailTokenPurpose,
    ttlMs: number,
    newEmail: string | null = null,
  ): Promise<IssuedEmailToken> {
    const tokens = manager.getRepository(EmailToken);
    await this.deleteUnused(manager, userId, purpose);

    const { token, hash } = generateToken();
    const expiresAt = new Date(Date.now() + ttlMs);
    const { id } = await tokens.save(
      tokens.create({
        userId,
        purpose,
        tokenHash: hash,
        newEmail: newEmail === null ? null : normalizeEmail(newEmail),
        expiresAt,
        usedAt: null,
      }),
    );
    return { id, token, expiresAt };
  }

  /** The user's links for `purpose` that were not used stop working. */
  async deleteUnused(
    manager: EntityManager,
    userId: string,
    purpose: EmailTokenPurpose,
  ): Promise<void> {
    await manager.getRepository(EmailToken).delete({ userId, purpose, usedAt: IsNull() });
  }

  /**
   * The token row for a token from a link, whatever its state (used, expired):
   * the caller decides. With `lock`, the row stays locked until the transaction ends.
   */
  async findByToken(
    manager: EntityManager,
    token: string,
    purpose: EmailTokenPurpose,
    options: { lock?: boolean } = {},
  ): Promise<EmailToken | null> {
    return await manager.getRepository(EmailToken).findOne({
      where: { tokenHash: hashToken(token), purpose },
      lock: options.lock ? { mode: 'pessimistic_write' } : undefined,
    });
  }

  /** Spends the token: it cannot be used again. */
  async markUsed(manager: EntityManager, id: string, usedAt: Date): Promise<void> {
    await manager.getRepository(EmailToken).update({ id }, { usedAt });
  }
}
