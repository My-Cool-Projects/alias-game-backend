import type { Locale } from '../common/index.js';
import type { ROOM_STATUSES, ROUND_SECONDS, TEAM_NUMBERS } from './rooms.constants.js';

export type RoomStatus = (typeof ROOM_STATUSES)[number];
export type RoundSeconds = (typeof ROUND_SECONDS)[number];
export type TeamNumber = (typeof TEAM_NUMBERS)[number];

/**
 * The game rules of a room, copied from the defaults when it is created, so a
 * later change of the defaults never touches it (game rules, section 2).
 * `schemaVersion` tells a reader which fields to expect.
 */
export interface RoomRules {
  schemaVersion: 1;
  /** Points for a guessed word. */
  guessPoints: number;
  /** Points taken for a skipped word. */
  skipPenalty: number;
  /** Points taken for an explainer violation. */
  violationPenalty: number;
  /** Skips an explainer has per round. */
  skipLimit: number;
  /** Guessed words in a row, without a skip, for the streak bonus. */
  streakLength: number;
  /** Points of the streak bonus, given once per round. */
  streakBonus: number;
}

/** The settings a player chooses when creating a room. */
export interface NewRoom {
  language: Locale;
  themeId: number;
  roundSeconds: RoundSeconds;
  targetScore: number;
}

/** What the host changes of a room's settings, in the lobby; at least one field. */
export type RoomSettingsChanges = Partial<NewRoom>;

/** A player of a room as other players see them. */
export interface RoomPlayerView {
  userId: string;
  nickname: string;
  /** NULL until the player picks a team. */
  teamNo: TeamNumber | null;
  joinedAt: Date;
}

/** A room as its players and those about to join see it. */
export interface RoomView {
  code: string;
  language: Locale;
  theme: { id: number; code: string; titles: Record<Locale, string> };
  roundSeconds: RoundSeconds;
  targetScore: number;
  rules: RoomRules;
  status: RoomStatus;
  hostId: string;
  createdAt: Date;
  /** Goes up with every change players see; the version of `room:state`. */
  version: number;
  /** In the order they joined: the first one becomes the host when the host leaves. */
  players: RoomPlayerView[];
}

/**
 * A committed change of a room's lobby, for the game channel to pass on: the
 * sockets of who joined or left follow them, and the room gets a new
 * snapshot.
 */
export interface RoomChange {
  code: string;
  /** A player who joined the room, or created it. */
  joined?: string;
  /** A player who left the room, or was removed from it. */
  left?: string;
  /** The host removed `left`. */
  kicked?: true;
  /**
   * The last player left, or the maintenance job closed the abandoned lobby:
   * the room is closed, nobody gets a snapshot.
   */
  closed?: true;
}

/** A lobby and its players, as the maintenance job checks who is online. */
export interface LobbyPlayers {
  id: string;
  code: string;
  playerIds: string[];
}

/** A player of a room starting a game: every one of them is in a team. */
export interface StartingPlayer {
  userId: string;
  teamNo: TeamNumber;
}
