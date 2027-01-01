import { THROTTLE_KEY_PREFIX } from '../throttling/throttling.constants.js';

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
  gameStart: 'game:start',
  roundStart: 'round:start',
  wordSkip: 'word:skip',
  /** A message to the room's chat: a hint, an answer, or a plain message. */
  chatMessage: 'chat:message',
} as const;

/** Server-to-client events. */
export const SERVER_EVENTS = {
  /** The session ended (another sign-in, sign-out, password reset); the socket closes next. */
  sessionRevoked: 'session:revoked',
  /** This instance is stopping: its sockets close and reconnect to another one. */
  serverRestarting: 'server:restarting',
  /** The maintenance mode went on or off; on connection too while it is on. */
  serverMaintenance: 'server:maintenance',
  /** The full lobby snapshot, with its version. */
  roomState: 'room:state',
  /** A player's first socket connected or last one disconnected. */
  roomPresence: 'room:presence',
  /** The host removed the user from the room. */
  roomKicked: 'room:kicked',
  /** The full snapshot of the room's running game, with its version; never the word. */
  gameState: 'game:state',
  /** The explainer started the round: its deadline, by the server's clock. */
  roundStarted: 'round:started',
  /** The word to explain, to the explainer's sockets only. */
  wordAssigned: 'word:assigned',
  /** The round's time ran out: its summary. */
  roundEnded: 'round:ended',
  /** A guesser named the word: it and who guessed it. */
  wordGuessed: 'word:guessed',
  /** The explainer skipped the word; not which one, it goes back to the deck. */
  wordSkipped: 'word:skipped',
  /** The teams' scores after a change. */
  scoreUpdated: 'score:updated',
  /** The game ended: its result. The room is back in its lobby. */
  gameEnded: 'game:ended',
  /** A message of the room's chat. */
  chatMessage: 'chat:message',
  /** The room's latest messages: on room:sync, and to a player who joins. */
  chatHistory: 'chat:history',
} as const;

/**
 * The version of this socket contract, independent of the REST `/v1`: it goes
 * up when an event changes in a way older clients cannot handle. Clients send
 * theirs in the handshake (`auth.protocolVersion`).
 */
export const PROTOCOL_VERSION = 1;
/** The oldest protocol this server still serves; older clients must update. */
export const MIN_PROTOCOL_VERSION = 1;
/** Characters of `auth.clientVersion` kept for the logs. */
export const CLIENT_VERSION_MAX_LENGTH = 64;

/** Sockets a user may have open at once, on every instance: about one per tab. */
export const SOCKETS_PER_USER = 10;
/** The Redis set of a user's open sockets. */
export const userSocketsKey = (userId: string) => `sockets:${userId}`;
/**
 * How long an open socket counts without a heartbeat. Longer than Socket.IO
 * keeps a silent connection: pingInterval and pingTimeout are 45 s together.
 */
export const SOCKET_ENTRY_TTL_MS = 60_000;

/** Events a user may send in a window, on all their sockets. */
export const SOCKET_EVENT_LIMIT = { limit: 100, ttlMs: 10_000 } as const;
/** The Redis counter of a user's events. */
export const socketEventsKey = (userId: string) => `${THROTTLE_KEY_PREFIX}events:${userId}`;

/** `connect_error` messages (and `data.code`) of a refused handshake. */
export const HANDSHAKE_ERRORS = {
  /** No valid access token, or its session or account cannot sign in. */
  unauthorized: 'UNAUTHORIZED',
  /** No protocolVersion, or one older than MIN_PROTOCOL_VERSION. */
  updateRequired: 'UPDATE_REQUIRED',
  /** A protocolVersion newer than this server's. */
  unsupportedProtocol: 'UNSUPPORTED_PROTOCOL',
  /** The user has SOCKETS_PER_USER open already. */
  tooManyConnections: 'TOO_MANY_CONNECTIONS',
} as const;

// Stored states of a game and its rounds (DB doc, sections 5 and 6).
/** active: being played; paused: waits for players; finished: has a result; aborted: ended without one. */
export const GAME_STATUSES = ['active', 'paused', 'finished', 'aborted'] as const;
/**
 * A round (one team's turn) waits for its explainer to start it, runs, is
 * paused, ended at its deadline, or was cut short.
 */
export const ROUND_STATUSES = ['ready', 'active', 'paused', 'finished', 'aborted'] as const;
/** What became of a word shown in a round; `expired`: not guessed when the time ran out. */
export const ROUND_WORD_RESULTS = ['pending', 'guessed', 'skipped', 'expired'] as const;
/** Why a team's score changed. */
export const SCORE_REASONS = ['guessed', 'skip', 'streakBonus', 'penalty'] as const;

/** Statuses of a game that is still running: one per room. */
export const RUNNING_GAME_STATUSES = ['active', 'paused'] as const;
/** Statuses of a round that is still open: one per game. */
export const OPEN_ROUND_STATUSES = ['ready', 'active', 'paused'] as const;

/** Values of `code` in game error bodies (see game.errors.ts). */
export const GAME_ERROR_CODES = {
  noWords: 'NO_WORDS',
  gameNotRunning: 'GAME_NOT_RUNNING',
  notExplainer: 'NOT_EXPLAINER',
  roundNotReady: 'ROUND_NOT_READY',
  roundNotActive: 'ROUND_NOT_ACTIVE',
  notYourTurn: 'NOT_YOUR_TURN',
  skipLimit: 'SKIP_LIMIT',
  wordChanged: 'WORD_CHANGED',
  gamePaused: 'GAME_PAUSED',
} as const;

/** Limits of an answer (game rules, section 6). */
export const ANSWER_MAX_LENGTH = 64;
export const ANSWER_MAX_WORDS = 5;

/** The BullMQ queue of the game's timers (technical spec, A9). */
export const ROUND_TIMERS_QUEUE = 'round-timers';
/** The job that ends a round at its deadline. */
export const ROUND_END_JOB = 'round-end';
/** The job that aborts a round whose explainer did not come back in time. */
export const EXPLAINER_AWAY_JOB = 'explainer-away';
/** The job that ends a game whose pause ran out. */
export const GAME_PAUSE_JOB = 'game-pause';

// One job per deadline: adding it again changes nothing, and a deadline that
// moves (a pause, a new absence) gets its own job. BullMQ refuses ":" in ids.
export const roundEndJobId = (roundId: string, endsAt: Date) =>
  `${ROUND_END_JOB}-${roundId}-${endsAt.getTime()}`;
export const explainerAwayJobId = (roundId: string, until: Date) =>
  `${EXPLAINER_AWAY_JOB}-${roundId}-${until.getTime()}`;
export const gamePauseJobId = (gameId: string, until: Date) =>
  `${GAME_PAUSE_JOB}-${gameId}-${until.getTime()}`;

/** How long the explainer of an open round has to come back (game rules, section 13). */
export const EXPLAINER_AWAY_SECONDS = 20;
/** How long a game waits for a team to have two connected players again (game rules, section 13). */
export const GAME_PAUSE_SECONDS = 180;

// Server restarts (game rules, section 13; technical spec, A9).
/** Each instance writes its clock (ms) here every HEARTBEAT_INTERVAL_MS. */
export const HEARTBEAT_KEY = 'server:heartbeat';
export const HEARTBEAT_INTERVAL_MS = 2_000;
/**
 * Every instance's last heartbeat: a sorted set of instance ids scored by
 * Redis's clock (ms), written with the one above. An entry older than INSTANCE_STALE_AFTER_MS is an
 * instance gone without its sockets' disconnects (SIGKILL, a lost host, or a
 * shutdown whose clients did not come back): whoever removes it checks who
 * is connected in every running game.
 */
export const INSTANCES_KEY = 'server:instances';
/** Three heartbeats missed. */
export const INSTANCE_STALE_AFTER_MS = 3 * HEARTBEAT_INTERVAL_MS;
/** Held by the instance that checks the downtime on its start; timers wait for it. */
export const RECOVERY_LOCK_KEY = 'server:recovery';
export const RECOVERY_LOCK_MS = 60_000;
/** A shorter downtime is not made up for. */
export const DOWNTIME_EXTEND_AFTER_MS = 10_000;
/** A longer downtime ends the running games without a winner. */
export const DOWNTIME_ABORT_AFTER_MS = 10 * 60_000;
/** On shutdown this instance's sockets close this many at a time, so their clients reconnect spread out. */
export const SHUTDOWN_SOCKET_BATCH = 100;
export const SHUTDOWN_BATCH_DELAY_MS = 100;
