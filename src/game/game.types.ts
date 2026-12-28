import type { SocketSession } from '../auth/auth.types.js';
import type { RoomPlayerView, RoomView, TeamNumber } from '../rooms/rooms.types.js';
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

/** The events of a round that change its team's score; the streak bonus follows from them. */
export type RoundEvent = Exclude<ScoreReason, 'streakBonus'>;

/** What scoring needs of a running round and its team. */
export interface ScoreState {
  /** The team's score, never below 0. */
  score: number;
  /** Words guessed in a row in this round, without a skip or a violation. */
  streak: number;
  /** Whether this round already gave the streak bonus (once per round). */
  streakBonusGiven: boolean;
}

/** One row of `score_events`: `delta` is the actual change, after keeping the score at 0 or more. */
export interface ScoreChange {
  reason: ScoreReason;
  delta: number;
}

/** A round's state after an event, and the score changes to record, in order. */
export interface ScoreOutcome extends ScoreState {
  changes: ScoreChange[];
}

/** One value per team, such as the scores or the rounds played. */
export type TeamValues = Readonly<Record<TeamNumber, number>>;

/** A player who may explain the team's next round, and how many rounds they explained. */
export interface ExplainerCandidate {
  userId: string;
  turns: number;
}

/** Whether a game ends, and its winner: null is a draw. */
export type GameEnd = { over: false } | { over: true; winnerTeam: TeamNumber | null };
