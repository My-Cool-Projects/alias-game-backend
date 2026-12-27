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
