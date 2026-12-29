import { Injectable, Logger } from '@nestjs/common';

import { DataSource } from 'typeorm';

import { EXPIRED_TOKENS_BATCH, EXPIRED_TOKENS_KEPT_MS } from './auth.constants.js';

/**
 * Deletes, for the maintenance job, the links and refresh token families
 * that expired EXPIRED_TOKENS_KEPT_MS ago (technical spec, A9). A family
 * goes with its tokens (ON DELETE CASCADE); the tokens of a family still
 * valid stay, as the spent ones reveal a reuse. At most EXPIRED_TOKENS_BATCH
 * rows of each table go per run: the next run takes the rest.
 */
@Injectable()
export class ExpiredTokens {
  private readonly logger = new Logger(ExpiredTokens.name);

  constructor(private readonly dataSource: DataSource) {}

  /** How many links and families it deleted. */
  async deleteExpired(): Promise<{ emailTokens: number; refreshTokenFamilies: number }> {
    const emailTokens = await this.deleteBatch('email_tokens');
    const refreshTokenFamilies = await this.deleteBatch('refresh_token_families');
    if (emailTokens + refreshTokenFamilies > 0) {
      this.logger.log(
        `Deleted ${emailTokens} expired links and ${refreshTokenFamilies} expired refresh token families`,
      );
    }
    return { emailTokens, refreshTokenFamilies };
  }

  private async deleteBatch(table: 'email_tokens' | 'refresh_token_families'): Promise<number> {
    const [, affected] = (await this.dataSource.query(
      `DELETE FROM "${table}" WHERE "id" IN (
         SELECT "id" FROM "${table}"
         WHERE "expiresAt" < now() - $1 * interval '1 millisecond'
         LIMIT $2)`,
      [EXPIRED_TOKENS_KEPT_MS, EXPIRED_TOKENS_BATCH],
    )) as [unknown, number];
    return affected;
  }
}
