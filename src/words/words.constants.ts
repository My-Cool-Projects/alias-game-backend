/** Column sizes; the CSV import checks the same limits. */
export const THEME_CODE_MAX_LENGTH = 40;
export const THEME_TITLE_MAX_LENGTH = 80;
export const WORD_MAX_LENGTH = 64;

/** Theme codes: lower-case Latin letters and digits in hyphen-separated parts, e.g. `animals`, `sci-fi`. */
export const THEME_CODE_PATTERN = '^[a-z0-9]+(-[a-z0-9]+)*$';
