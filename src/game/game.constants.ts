/** The namespace of the game channel; the version is part of the contract. */
export const GAME_NAMESPACE = '/v1/game';

// Socket.IO rooms (technical spec, A6).
/** Every socket of the user: personal events, e.g. the word for the explainer. */
export const userRoom = (userId: string) => `user:${userId}`;
/** The sockets of one sign-in session: those of a new sign-in stay when it replaces the old one. */
export const sessionRoom = (sid: string) => `session:${sid}`;

/** Server-to-client events. */
export const SERVER_EVENTS = {
  /** The session ended (another sign-in, sign-out, password reset); the socket closes next. */
  sessionRevoked: 'session:revoked',
} as const;

/** `connect_error` of a handshake without a valid access token. */
export const HANDSHAKE_UNAUTHORIZED = 'UNAUTHORIZED';
