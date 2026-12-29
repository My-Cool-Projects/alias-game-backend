import type { RoomRules } from './rooms.types.js';

/**
 * Room codes: 8 characters of upper-case Latin letters and digits without
 * the look-alikes 0/O, 1/I/L, e.g. `K7P2QX9M`. 31^8 codes, so a room cannot
 * be found by guessing.
 */
export const ROOM_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const ROOM_CODE_LENGTH = 8;
export const ROOM_CODE_PATTERN = `^[A-HJKMNP-Z2-9]{${ROOM_CODE_LENGTH}}$`;

/** lobby: players gather; playing: a game is running; closed: the last player left. */
export const ROOM_STATUSES = ['lobby', 'playing', 'closed'] as const;

/** Round lengths a room can choose, in seconds. */
export const ROUND_SECONDS = [30, 60, 90] as const;

/** The two teams of a room. */
export const TEAM_NUMBERS = [1, 2] as const;

/** Players per team: a game starts only with this many in each. */
export const TEAM_MIN_PLAYERS = 2;
export const TEAM_MAX_PLAYERS = 6;

/** Players a room holds: two full teams. More cannot join (ROOM_FULL). */
export const ROOM_MAX_PLAYERS = TEAM_NUMBERS.length * TEAM_MAX_PLAYERS;

/** The winning score a room may choose (game rules: 30 by default). */
export const TARGET_SCORE_DEFAULT = 30;
export const TARGET_SCORE_MIN = 10;
export const TARGET_SCORE_MAX = 100;

/**
 * The scoring rules a new room copies (game rules, sections 11 and 16). Admin
 * settings replace these defaults in sprint 7.
 */
export const DEFAULT_ROOM_RULES: Readonly<RoomRules> = Object.freeze({
  schemaVersion: 1,
  guessPoints: 1,
  skipPenalty: 1,
  violationPenalty: 1,
  skipLimit: 3,
  streakLength: 5,
  streakBonus: 1,
});

/** New codes tried when a generated one is taken, before giving up with a 500. */
export const ROOM_CODE_ATTEMPTS = 5;

/** Values of `code` in room error bodies (see rooms.errors.ts). */
export const ROOMS_ERROR_CODES = {
  roomNotFound: 'ROOM_NOT_FOUND',
  alreadyInRoom: 'ALREADY_IN_ROOM',
  roomInGame: 'ROOM_IN_GAME',
  roomFull: 'ROOM_FULL',
  notInRoom: 'NOT_IN_ROOM',
  teamFull: 'TEAM_FULL',
  notHost: 'NOT_HOST',
  playerNotFound: 'PLAYER_NOT_FOUND',
  cannotKickSelf: 'CANNOT_KICK_SELF',
  playerWithoutTeam: 'PLAYER_WITHOUT_TEAM',
  teamTooSmall: 'TEAM_TOO_SMALL',
} as const;

/**
 * A lobby none of whose players has been online this long is abandoned, and
 * the maintenance job closes it (decision of 29.12.2026).
 */
export const ROOM_ABANDONED_AFTER_MS = 30 * 60 * 1000;
