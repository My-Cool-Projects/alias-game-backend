import type { SocketSession } from '../auth/auth.types.js';
import type { RoomPlayerView, RoomView } from '../rooms/rooms.types.js';
import type {
  GAME_STATUSES,
  ROUND_STATUSES,
  ROUND_WORD_RESULTS,
  SCORE_REASONS,
} from './game.constants.js';

/**
 * The acknowledgement of every client event: `{ ok: true }`, or the refusal
 * with the code REST would answer (and `details` of VALIDATION_FAILED).
 */
export type GameAck = { ok: true } | GameRefusal;

export interface GameRefusal {
  ok: false;
  code: string;
  details?: unknown;
}

/** A player in `room:state`: `online` while one of their sockets is connected. */
export interface RoomStatePlayer extends RoomPlayerView {
  online: boolean;
}

/** `room:state`: the lobby as its players see it. */
export interface RoomState extends Omit<RoomView, 'players'> {
  players: RoomStatePlayer[];
}

/** `room:presence`. */
export interface RoomPresence {
  userId: string;
  online: boolean;
}

/** `room:kicked`: the host removed the user from this room. */
export interface RoomKicked {
  code: string;
}

/** What the game channel keeps on a socket (`socket.data`). */
export interface GameSocketData {
  /** Set at the handshake (GameGateway): the session the socket belongs to. */
  session?: SocketSession;
}

export type GameStatus = (typeof GAME_STATUSES)[number];
export type RoundStatus = (typeof ROUND_STATUSES)[number];
export type RoundWordResult = (typeof ROUND_WORD_RESULTS)[number];
export type ScoreReason = (typeof SCORE_REASONS)[number];
