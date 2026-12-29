/** What a link sent by email does. */
export const EMAIL_TOKEN_PURPOSES = ['activation', 'passwordReset', 'emailChange'] as const;

/** Values of `code` in auth error bodies (see auth.errors.ts). */
export const AUTH_ERROR_CODES = {
  emailTaken: 'EMAIL_TAKEN',
  tokenInvalid: 'TOKEN_INVALID',
  tokenExpired: 'TOKEN_EXPIRED',
  accountNotFound: 'ACCOUNT_NOT_FOUND',
  alreadyActivated: 'ALREADY_ACTIVATED',
  invalidCredentials: 'INVALID_CREDENTIALS',
  accountNotActivated: 'ACCOUNT_NOT_ACTIVATED',
  accountBlocked: 'ACCOUNT_BLOCKED',
  refreshTokenInvalid: 'REFRESH_TOKEN_INVALID',
  sessionReplaced: 'SESSION_REPLACED',
  sessionEnded: 'SESSION_ENDED',
  invalidCurrentPassword: 'INVALID_CURRENT_PASSWORD',
} as const;

/** How long an activation link works. */
export const ACTIVATION_TTL_HOURS = 24;
export const ACTIVATION_TTL_MS = ACTIVATION_TTL_HOURS * 60 * 60 * 1000;

/** Frontend page that activates an account: FRONTEND_URL/activate?token=... */
export const ACTIVATION_PATH = '/activate';

/** How long a password reset link works: shorter than activation, it opens a live account. */
export const PASSWORD_RESET_TTL_MINUTES = 60;
export const PASSWORD_RESET_TTL_MS = PASSWORD_RESET_TTL_MINUTES * 60 * 1000;

/** Frontend page that sets a new password: FRONTEND_URL/reset?token=... */
export const PASSWORD_RESET_PATH = '/reset';

/** How long a link confirming a new email works. */
export const EMAIL_CHANGE_TTL_HOURS = 24;
export const EMAIL_CHANGE_TTL_MS = EMAIL_CHANGE_TTL_HOURS * 60 * 60 * 1000;

/** Frontend page that confirms a new email: FRONTEND_URL/confirm-email?token=... */
export const EMAIL_CHANGE_PATH = '/confirm-email';

/** Lifetime of an access token: a blocked user or a revoked session keeps it until then. */
export const ACCESS_TOKEN_TTL = '15m';
/** Lifetime of one refresh token; each refresh issues a new one. */
export const REFRESH_TOKEN_TTL = '14d';
export const REFRESH_TOKEN_TTL_MS = 14 * 24 * 60 * 60 * 1000;
/** A sign-in lasts at most this long, however often it is refreshed. */
export const REFRESH_FAMILY_TTL = '30d';
export const REFRESH_FAMILY_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * Redis key holding the `sid` of the account's one active session: a new
 * sign-in overwrites it, sign-out deletes it. Lives as long as a sign-in can.
 */
export const SESSION_KEY_PREFIX = 'session:user:';

/**
 * The cookie that carries the refresh token. Path limits it to the auth
 * routes, so no other request sends it; SameSite=Strict keeps other sites'
 * requests from sending it.
 */
export const REFRESH_TOKEN_COOKIE = 'refreshToken';
export const REFRESH_TOKEN_COOKIE_PATH = '/api/v1/auth';

/**
 * Failed sign-ins with one email, from any address, before sign-in with it is
 * refused (429) until the window ends. A successful sign-in starts over.
 */
export const SIGN_IN_FAILURES_PER_EMAIL = { limit: 5, ttl: 15 * 60_000 } as const;

/** Account emails (activation, password reset, email change) to one address in a window. */
export const EMAILS_PER_ADDRESS = { limit: 5, ttl: 15 * 60_000 } as const;

/**
 * How long an expired link or refresh token family is kept before the
 * maintenance job deletes it: a link opened a little late still answers that
 * it expired, not that it is unknown.
 */
export const EXPIRED_TOKENS_KEPT_MS = 7 * 24 * 60 * 60 * 1000;
/** Rows of each table the job deletes in one run, so its statements stay short. */
export const EXPIRED_TOKENS_BATCH = 1_000;
