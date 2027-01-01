import { RefreshTokenError, TokenService } from '@nestjs/authentication';
import { Injectable } from '@nestjs/common';

import { UsersRepository } from '../users/users.repository.js';
import { canSignIn } from './account-status.js';
import { ActiveSessionService } from './active-session.service.js';
import { accountBlocked, refreshTokenInvalid } from './auth.errors.js';
import type { SignedIn } from './auth.types.js';
import { RefreshTokensStore } from './refresh-tokens.store.js';

/** Renewing and ending the session a sign-in started. */
@Injectable()
export class SessionTokensService {
  constructor(
    private readonly tokens: TokenService,
    private readonly sessions: ActiveSessionService,
    private readonly users: UsersRepository,
    private readonly refreshTokens: RefreshTokensStore,
  ) {}

  /**
   * Spends the refresh token for a new pair. A token used twice revokes its
   * whole session (two parties hold it: one of them stole it).
   */
  async refresh(refreshToken: string | undefined): Promise<SignedIn> {
    if (!refreshToken) {
      throw refreshTokenInvalid();
    }
    try {
      const {
        accessToken,
        expiresIn,
        refreshToken: next,
      } = await this.tokens.refresh(refreshToken, {
        // Runs before the token is spent: throwing here refuses the refresh
        // and leaves the token as it was.
        claims: async (claims, userId) => {
          await this.sessions.assertCurrent(userId, claims.sid);
          const user = await this.users.findById(userId);
          if (!user || !user.activatedAt) {
            throw refreshTokenInvalid();
          }
          if (!canSignIn(user)) {
            throw accountBlocked();
          }
          return claims;
        },
      });
      return { accessToken, expiresIn, refreshToken: next };
    } catch (error) {
      if (error instanceof RefreshTokenError) {
        if (error.reason === 'invalid') await this.assertNotEnded(refreshToken);
        // Unknown, expired or reused: the client signs in again either way.
        throw refreshTokenInvalid();
      }
      throw error;
    }
  }

  /**
   * A sign-in elsewhere, a sign-out and a password reset revoke the refresh
   * tokens, which TokenService calls just "invalid". Throws SESSION_REPLACED or
   * SESSION_ENDED for such a token, so that the player can be told why.
   */
  private async assertNotEnded(refreshToken: string): Promise<void> {
    const record = await this.refreshTokens.findByToken(refreshToken);
    if (record) await this.sessions.assertCurrent(record.userId, record.claims?.sid);
  }

  /** Signs the account out: its refresh tokens and the session's access tokens stop working. */
  async logout(userId: string, sid: string): Promise<void> {
    await this.tokens.revokeAll(userId);
    await this.sessions.end(userId, sid);
  }
}
