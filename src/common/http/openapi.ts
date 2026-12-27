/** The 401 of a route behind sign-in, as OpenAPI describes it. */
export const SIGNED_IN_UNAUTHORIZED_DESCRIPTION =
  'code MISSING_CREDENTIALS: no `Authorization: Bearer` header. code UNAUTHORIZED: the ' +
  'token is invalid or expired, or the account is blocked or deleted. code ' +
  'SESSION_REPLACED or SESSION_ENDED: the session is over. The client refreshes the ' +
  'token or signs in again.';
