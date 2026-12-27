import type { JwtClaims } from '@nestjs/authentication';

import type { Locale } from '../common/index.js';
import type { User } from '../users/user.entity.js';
import type { UserMailRecipient } from '../users/user.types.js';
import type { AUTH_ERROR_CODES, EMAIL_TOKEN_PURPOSES } from './auth.constants.js';

/** What a link sent by email does. */
export type EmailTokenPurpose = (typeof EMAIL_TOKEN_PURPOSES)[number];

/** Values of `code` in auth error bodies. */
export type AuthErrorCode = (typeof AUTH_ERROR_CODES)[keyof typeof AUTH_ERROR_CODES];

/** A token just issued for an email link. */
export interface IssuedEmailToken {
  id: string;
  /** The token for the link. Not stored: only its hash is. */
  token: string;
  expiresAt: Date;
}

/** A link issued in a transaction, to email after the commit. */
export interface EmailLinkToSend {
  purpose: EmailTokenPurpose;
  recipient: UserMailRecipient;
  token: IssuedEmailToken;
}

/** What RegistrationService.register() takes. */
export interface Registration {
  email: string;
  nickname: string;
  uiLocale?: Locale;
}

/** Data of the activation email. */
export interface ActivationMailData {
  /** Frontend page that activates the account; carries the one-time token. */
  link: string;
  nickname: string;
  /** How long the link works, in hours. */
  validHours: number;
}

/** Data of the password reset email. */
export interface PasswordResetMailData {
  /** Frontend page that sets the new password; carries the one-time token. */
  link: string;
  nickname: string;
  /** How long the link works, in minutes. */
  validMinutes: number;
}

/** Data of the email that confirms a new address; sent to that address. */
export interface EmailChangeMailData {
  /** Frontend page that confirms the change; carries the one-time token. */
  link: string;
  nickname: string;
  /** How long the link works, in hours. */
  validHours: number;
}

/** Data of the notice sent to the old address once the change is confirmed. */
export interface EmailChangedMailData {
  nickname: string;
  /** The new address, masked: `n***@example.com`. */
  newEmail: string;
}

/** A confirmed email change, for the notice to the old address. */
export interface ConfirmedEmailChange {
  /** The account as it was locked, before the change. */
  user: User;
  oldEmail: string;
  newEmail: string;
  /** The link's token id: the notice's job id. */
  tokenId: string;
}

/** What a sign-in returns to the route: the refresh token goes into a cookie, not the body. */
export interface SignedIn {
  accessToken: string;
  /** Seconds until the access token expires. */
  expiresIn: number;
  refreshToken: string;
}

/**
 * A session that ended while it may have sockets open: the game gateway tells
 * them (`session:revoked`) and disconnects them.
 */
export interface SessionRevocation {
  userId: string;
  code: typeof AUTH_ERROR_CODES.sessionReplaced | typeof AUTH_ERROR_CODES.sessionEnded;
  /**
   * The session of a new sign-in, which replaced the others: its sockets stay.
   * Left out, every socket of the account closes (one session per account).
   */
  kept?: string;
}

/**
 * What a socket keeps from its handshake (`socket.data.session`): its events
 * are checked against this session, not against the access token, which
 * expires while the socket stays open.
 */
export interface SocketSession {
  userId: string;
  sid: string;
}

// Types `@CurrentUser()`, `@CurrentSession()` and AuthenticationContext:
// AccessTokenAuth loads the User entity on every request, and its session is
// the access token's claims (`sid` among them).
declare module '@nestjs/authentication' {
  interface AuthenticationTypes {
    user: User;
    session: JwtClaims;
  }
}
