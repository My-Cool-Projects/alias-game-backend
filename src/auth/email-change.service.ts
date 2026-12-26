import { PasswordHasher } from '@nestjs/authentication';
import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { DataSource } from 'typeorm';

import {
  maskEmail,
  normalizeEmail,
  uniqueViolationConstraint,
  ValidationErrorCode,
  validationFailed,
} from '../common/index.js';
import type { AppConfig } from '../config/config.types.js';
import { MailQueue } from '../email/mail.queue.js';
import type { User } from '../users/user.entity.js';
import { UsersRepository } from '../users/users.repository.js';
import {
  EMAIL_CHANGE_PATH,
  EMAIL_CHANGE_TTL_HOURS,
  EMAIL_CHANGE_TTL_MS,
} from './auth.constants.js';
import { accountBlocked, emailTaken, invalidCurrentPassword, tokenInvalid } from './auth.errors.js';
import type { ConfirmedEmailChange } from './auth.types.js';
import { EmailRateLimits } from './email-rate-limits.service.js';
import { assertUsable } from './email-token.rules.js';
import { EmailTokensRepository } from './email-tokens.repository.js';
import { EmailChangeMail } from './mails/email-change.mail.js';
import { EmailChangedMail } from './mails/email-changed.mail.js';

/**
 * Email change: the signed-in user asks for a new address (with the current
 * password), and the account moves to it once the link sent there is opened.
 * Until then the old address stays the account's. The old address is told
 * when the change is done, so the owner learns of a takeover.
 */
@Injectable()
export class EmailChangeService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly users: UsersRepository,
    private readonly emailTokens: EmailTokensRepository,
    private readonly passwords: PasswordHasher,
    private readonly mailQueue: MailQueue,
    // Explicit token: decorator metadata cannot name a type alias.
    @Inject(ConfigService) private readonly config: AppConfig,
    private readonly rateLimits: EmailRateLimits,
  ) {}

  /** Emails the confirmation link to `newEmail`; a previous request stops working. */
  async request(user: User, newEmail: string, currentPassword: string): Promise<void> {
    // The email is the way back into the account (password reset): moving it
    // needs the password, not only a session that may be someone else's.
    if (!(await this.passwords.verify(currentPassword, user.passwordHash))) {
      throw invalidCurrentPassword();
    }
    const email = normalizeEmail(newEmail);
    if (email === user.email) {
      throw validationFailed([{ field: 'email', code: ValidationErrorCode.SAME_EMAIL }]);
    }
    // Answers early when the address is taken now. Not the last word: it can
    // be registered before the link is opened, which confirm() handles.
    if (await this.users.findByEmail(email)) {
      throw emailTaken();
    }

    await this.rateLimits.consumeEmailTo(email);
    const token = await this.dataSource.transaction(
      async (manager) =>
        await this.emailTokens.issue(manager, user.id, 'emailChange', EMAIL_CHANGE_TTL_MS, email),
    );

    // After the commit. If queueing fails, asking again sends a new link.
    await this.mailQueue.enqueue(EmailChangeMail, {
      to: email,
      locale: user.uiLocale,
      data: {
        link: this.link(token.token),
        nickname: user.nickname,
        validHours: EMAIL_CHANGE_TTL_HOURS,
      },
      jobId: `email-change-${token.id}`,
    });
  }

  /** Moves the account to the address of the link, then tells the old address. */
  async confirm(token: string): Promise<void> {
    const change = await this.saveChange(token);

    await this.mailQueue.enqueue(EmailChangedMail, {
      to: change.oldEmail,
      locale: change.user.uiLocale,
      data: { nickname: change.user.nickname, newEmail: maskEmail(change.newEmail) },
      jobId: `email-changed-${change.tokenId}`,
    });
  }

  private async saveChange(token: string): Promise<ConfirmedEmailChange> {
    try {
      return await this.dataSource.transaction(async (manager) => {
        const found = await this.emailTokens.findByToken(manager, token, 'emailChange');
        assertUsable(found, new Date());
        // User first, then the token: the order the other flows lock them in.
        const user = await this.users.findByIdForUpdate(manager, found.userId);
        const locked = await this.emailTokens.findByToken(manager, token, 'emailChange', {
          lock: true,
        });
        assertUsable(locked, new Date());
        if (!user || !user.activatedAt || !locked.newEmail) {
          throw tokenInvalid();
        }
        if (user.blockedAt) {
          throw accountBlocked();
        }

        await this.users.changeEmail(manager, user.id, locked.newEmail);
        await this.emailTokens.markUsed(manager, locked.id, new Date());
        // A reset link already sent to the old address must not open the
        // account any more.
        await this.emailTokens.deleteUnused(manager, user.id, 'passwordReset');
        return { user, oldEmail: user.email, newEmail: locked.newEmail, tokenId: locked.id };
      });
    } catch (error) {
      // Registered by someone else since the request: checked by the unique
      // index, which concurrent requests cannot both pass. The link stays
      // unused, but cannot succeed while the address is taken.
      if (uniqueViolationConstraint(error) === 'usersEmailUq') {
        throw emailTaken();
      }
      throw error;
    }
  }

  private link(token: string): string {
    const url = new URL(EMAIL_CHANGE_PATH, this.config.get('FRONTEND_URL', { infer: true }));
    url.searchParams.set('token', token);
    return url.toString();
  }
}
