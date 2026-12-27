/** Column sizes; request validation uses the same limits. */
export const THEME_CODE_MAX_LENGTH = 40;
export const THEME_TITLE_MAX_LENGTH = 80;
export const WORD_MAX_LENGTH = 64;

/** Theme codes: lower-case Latin letters and digits in hyphen-separated parts, e.g. `animals`, `sci-fi`. */
export const THEME_CODE_PATTERN = '^[a-z0-9]+(-[a-z0-9]+)*$';

/** The largest theme id: the column is a smallint. */
export const THEME_ID_MAX = 32_767;

/** The largest word id: the column is an integer. */
export const WORD_ID_MAX = 2_147_483_647;

/** Words one POST /admin/words may add. */
export const WORDS_PER_REQUEST_MAX = 500;

/** Words per page of GET /admin/words. */
export const WORD_PAGE_DEFAULT = 50;
export const WORD_PAGE_MAX = 200;

/** live: new rooms can get them; retired: rooms created before still play them. */
export const WORD_STATUSES = ['live', 'retired', 'all'] as const;

/**
 * Redis key of a game's word pool (technical spec: `game:{roomId}:pool`). One
 * game at a time per room; a new game fills it again.
 */
export const gamePoolKey = (roomId: string) => `game:${roomId}:pool`;

/** Values of `code` in dictionary error bodies (see words.errors.ts). */
export const WORDS_ERROR_CODES = {
  themeNotFound: 'THEME_NOT_FOUND',
  themeCodeTaken: 'THEME_CODE_TAKEN',
  themeHasWords: 'THEME_HAS_WORDS',
  wordNotFound: 'WORD_NOT_FOUND',
  wordExists: 'WORD_EXISTS',
  wordRetired: 'WORD_RETIRED',
} as const;
