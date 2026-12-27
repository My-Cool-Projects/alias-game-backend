/** Column sizes; request validation uses the same limits. */
export const THEME_CODE_MAX_LENGTH = 40;
export const THEME_TITLE_MAX_LENGTH = 80;
export const WORD_MAX_LENGTH = 64;

/** Theme codes: lower-case Latin letters and digits in hyphen-separated parts, e.g. `animals`, `sci-fi`. */
export const THEME_CODE_PATTERN = '^[a-z0-9]+(-[a-z0-9]+)*$';

/** The largest theme id: the column is a smallint. */
export const THEME_ID_MAX = 32_767;

/** Values of `code` in dictionary error bodies (see words.errors.ts). */
export const WORDS_ERROR_CODES = {
  themeNotFound: 'THEME_NOT_FOUND',
  themeCodeTaken: 'THEME_CODE_TAKEN',
  themeHasWords: 'THEME_HAS_WORDS',
} as const;
