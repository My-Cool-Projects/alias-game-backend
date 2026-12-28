/** The namespace of the game channel; the version is part of the contract. */
export const GAME_NAMESPACE = '/v1/game';

// Socket.IO rooms (technical spec, A6).
/** Every socket of the user: personal events, e.g. the word for the explainer. */
export const userRoom = (userId: string) => `user:${userId}`;
/** The sockets of one sign-in session: those of a new sign-in stay when it replaces the old one. */
export const sessionRoom = (sid: string) => `session:${sid}`;
/** The sockets of the players of a room: its snapshots and presence. */
export const roomChannel = (code: string) => `room:${code}`;
const ROOM_CHANNEL_PREFIX = 'room:';
/** The code of the room a socket is in, from its Socket.IO rooms; undefined in none. */
export const roomCodeOf = (rooms: Iterable<string>): string | undefined => {
  for (const room of rooms) {
    if (room.startsWith(ROOM_CHANNEL_PREFIX)) return room.slice(ROOM_CHANNEL_PREFIX.length);
  }
  return undefined;
};

/** Client-to-server events; each one is answered with an acknowledgement (GameAck). */
export const CLIENT_EVENTS = {
  roomJoin: 'room:join',
  roomLeave: 'room:leave',
  teamJoin: 'team:join',
  roomSync: 'room:sync',
  roomSettings: 'room:settings',
  roomKick: 'room:kick',
  roomHost: 'room:host',
} as const;

/** Server-to-client events. */
export const SERVER_EVENTS = {
  /** The session ended (another sign-in, sign-out, password reset); the socket closes next. */
  sessionRevoked: 'session:revoked',
  /** The full lobby snapshot, with its version. */
  roomState: 'room:state',
  /** A player's first socket connected or last one disconnected. */
  roomPresence: 'room:presence',
  /** The host removed the user from the room. */
  roomKicked: 'room:kicked',
} as const;

/** `connect_error` of a handshake without a valid access token. */
export const HANDSHAKE_UNAUTHORIZED = 'UNAUTHORIZED';
