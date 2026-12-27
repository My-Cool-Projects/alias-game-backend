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
