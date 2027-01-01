import type { SocketSession } from '../auth/auth.types.js';
import type { ChatMessage } from '../chat/chat.types.js';
import type { RoomPlayerView, RoomView, TeamNumber } from '../rooms/rooms.types.js';
import type {
  GAME_STATUSES,
  ROUND_STATUSES,
  ROUND_WORD_RESULTS,
  SCORE_REASONS,
} from './game.constants.js';

/**
 * The acknowledgement of every client event: `{ ok: true }`, or the refusal
 * with the code REST would answer (and `details` of VALIDATION_FAILED,
 * CHAT_RATE_LIMITED and TOO_MANY_REQUESTS).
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

/** `server:maintenance`: the maintenance mode is on (no new room, no new game) or off. */
export interface ServerMaintenance {
  enabled: boolean;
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

/** The open round in `game:state`: ready for its explainer, running or paused. */
export interface GameStateRound {
  number: number;
  /** The team whose turn it is: the explainer's. */
  teamNo: TeamNumber;
  explainerId: string;
  status: RoundStatus;
  /** Null while the round is ready. */
  startedAt: Date | null;
  /** The server's deadline; null while ready or paused. */
  endsAt: Date | null;
  /** Time left of a paused round. */
  remainingMs: number | null;
  /** The explainer has no socket: the round is aborted at this time unless they come back. */
  explainerAwayUntil: Date | null;
  skipsUsed: number;
  /** The words guessed in this round so far, in order: for a client that missed `word:guessed`. */
  guessedWords: GuessedWord[];
}

/** A word guessed in a round, and by whom. */
export interface GuessedWord {
  text: string;
  /** The user's id. */
  guessedBy: string;
}

/** `game:state`: the running game of a room as its players see it; never the word. */
export interface GameState {
  /** The room's code. */
  code: string;
  /** Goes up with every change of the game; keep a snapshot only if it is newer. */
  version: number;
  status: GameStatus;
  /** A paused game ends without a winner at this time, unless both teams have two connected players again. */
  pausedUntil: Date | null;
  /** Null while the game runs, and in a draw. */
  winnerTeam: TeamNumber | null;
  startedAt: Date;
  finishedAt: Date | null;
  teams: { teamNo: TeamNumber; score: number }[];
  /** Who plays, as at the start; `left` once a player left the game. */
  players: { userId: string; teamNo: TeamNumber; left: boolean }[];
  round: GameStateRound | null;
  /** The server's clock when the snapshot was made, for the client's timer. */
  serverTime: Date;
}

/** `round:started`. */
export interface RoundStarted {
  code: string;
  number: number;
  teamNo: TeamNumber;
  explainerId: string;
  startedAt: Date;
  endsAt: Date;
  /** The server's clock when the round started, for the client's timer. */
  serverTime: Date;
}

/** `word:assigned`: to the explainer only. */
export interface WordAssigned {
  code: string;
  /** The round the word belongs to. */
  number: number;
  /** Which word of the round it is: 1, 2, ...; `word:skip` names it. */
  wordNumber: number;
  text: string;
}

/** `round:ended`: the summary of a round whose time ran out, or that was cut short. */
export interface RoundEnded {
  code: string;
  number: number;
  /** timeUp: at its deadline; explainerGone: its explainer left, or did not come back in time. */
  reason: RoundEndReason;
  teamNo: TeamNumber;
  explainerId: string;
  /** The words shown, in order, with what became of each. */
  words: { text: string; result: Exclude<RoundWordResult, 'pending'> }[];
  /** The change of the team's score in this round. */
  points: number;
}

/** `word:guessed`. */
export interface WordGuessed {
  code: string;
  number: number;
  text: string;
  guessedBy: string;
}

/** `word:skipped`: not which word, it goes back to the deck. */
export interface WordSkipped {
  code: string;
  number: number;
  skipsUsed: number;
}

/** `score:updated`. */
export interface ScoreUpdated {
  code: string;
  teams: { teamNo: TeamNumber; score: number }[];
}

/** Why a round ended. */
export type RoundEndReason = 'timeUp' | 'explainerGone';

/**
 * `game:ended`: by score after a full circle, at once when the words ran out,
 * or without a winner when a pause ran out (abandoned) or the server was down
 * too long (interrupted).
 */
export interface GameEnded {
  code: string;
  reason: 'score' | 'noWords' | 'abandoned' | 'interrupted';
  /** Null in a draw. */
  winnerTeam: TeamNumber | null;
  teams: { teamNo: TeamNumber; score: number }[];
}

/**
 * A game changed: its room gets the events of the change, then the new
 * `game:state`. A change of nothing but a chat message sends no snapshot: the
 * game is the same (a plain message also comes from a room without a game).
 */
export interface GameChange {
  /** The room's code. */
  code: string;
  /** A message of the room's chat; it goes first, before what a right answer changes. */
  message?: ChatMessage;
  roundStarted?: RoundStarted;
  wordGuessed?: WordGuessed;
  wordSkipped?: WordSkipped;
  scoreUpdated?: ScoreUpdated;
  /** The explainer and their (next) word. */
  word?: { userId: string; assigned: WordAssigned };
  roundEnded?: RoundEnded;
  gameEnded?: GameEnded;
  /**
   * A round was created whose explainer may have no socket: the game channel
   * checks who is connected.
   */
  checkPresence?: true;
}

/** The data of a round-end or explainer-away job. */
export interface RoundEndJob {
  roundId: string;
}

/** The data of a game-pause job. */
export interface GamePauseJob {
  gameId: string;
}
