/**
 * Codes the API sends in `details[].code` of a VALIDATION_FAILED error, instead of
 * English text: the frontend translates them. Values equal their names.
 *
 * Length codes carry the limit. When a limit constant changes (for example
 * EMAIL_MAX_LENGTH), rename the code too and tell the frontend: a unit test
 * fails until the code and the constant agree.
 */
export enum ValidationErrorCode {
  /** Any value that fails a rule without its own code (fallback). */
  INVALID_VALUE = 'INVALID_VALUE',
  /** A field the endpoint does not accept, e.g. `role` at registration. */
  PROPERTY_NOT_ALLOWED = 'PROPERTY_NOT_ALLOWED',
  /** A PATCH body without any field to change (`field` is ''). */
  NOTHING_TO_UPDATE = 'NOTHING_TO_UPDATE',

  MUST_BE_STRING = 'MUST_BE_STRING',
  MUST_BE_BOOLEAN = 'MUST_BE_BOOLEAN',
  MUST_BE_INTEGER = 'MUST_BE_INTEGER',
  MUST_BE_ARRAY = 'MUST_BE_ARRAY',
  MUST_BE_OBJECT = 'MUST_BE_OBJECT',
  MUST_NOT_BE_EMPTY = 'MUST_NOT_BE_EMPTY',
  /** A number outside its range, e.g. an id below 1. */
  OUT_OF_RANGE = 'OUT_OF_RANGE',

  MIN_STRING_LENGTH_3 = 'MIN_STRING_LENGTH_3',
  MIN_STRING_LENGTH_8 = 'MIN_STRING_LENGTH_8',
  MAX_STRING_LENGTH_20 = 'MAX_STRING_LENGTH_20',
  MAX_STRING_LENGTH_40 = 'MAX_STRING_LENGTH_40',
  MAX_STRING_LENGTH_64 = 'MAX_STRING_LENGTH_64',
  MAX_STRING_LENGTH_80 = 'MAX_STRING_LENGTH_80',
  MAX_STRING_LENGTH_100 = 'MAX_STRING_LENGTH_100',
  MAX_STRING_LENGTH_128 = 'MAX_STRING_LENGTH_128',
  MAX_STRING_LENGTH_255 = 'MAX_STRING_LENGTH_255',
  MAX_STRING_LENGTH_1000 = 'MAX_STRING_LENGTH_1000',

  ARRAY_MIN_SIZE_1 = 'ARRAY_MIN_SIZE_1',
  ARRAY_MAX_SIZE_500 = 'ARRAY_MAX_SIZE_500',

  INVALID_EMAIL = 'INVALID_EMAIL',
  /** The new email is the account's current one. */
  SAME_EMAIL = 'SAME_EMAIL',
  /** Allowed: Latin or Cyrillic (ru, uk) letters, digits, "_" and "-". */
  INVALID_NICKNAME_CHARACTERS = 'INVALID_NICKNAME_CHARACTERS',
  /** Theme codes: lower-case Latin letters and digits in hyphen-separated parts, e.g. `sci-fi`. */
  INVALID_THEME_CODE = 'INVALID_THEME_CODE',
  /**
   * A word not spelled with the letters of its game language (and spaces,
   * hyphens, the apostrophe in en and uk), e.g. a Ukrainian word in ru.
   */
  INVALID_WORD_CHARACTERS = 'INVALID_WORD_CHARACTERS',
  /** Not one of live, retired, all. */
  INVALID_WORD_STATUS = 'INVALID_WORD_STATUS',
  /** Not 8 characters of A-Z and 2-9 without 0/O, 1/I/L (case is ignored). */
  INVALID_ROOM_CODE = 'INVALID_ROOM_CODE',
  /** Not one of 30, 60, 90. */
  INVALID_ROUND_SECONDS = 'INVALID_ROUND_SECONDS',
  /** Not one of the teams 1, 2. */
  INVALID_TEAM_NO = 'INVALID_TEAM_NO',
  /** Not a user id (a UUID). */
  INVALID_USER_ID = 'INVALID_USER_ID',
  /** Not a message id of the sender's own (a UUID). */
  INVALID_CLIENT_ID = 'INVALID_CLIENT_ID',
  /** An answer of more than 5 words (game rules, section 6). */
  MAX_WORDS_5 = 'MAX_WORDS_5',
  /** No active theme with this id has words in the game language (see GET /themes). */
  THEME_NOT_PLAYABLE = 'THEME_NOT_PLAYABLE',
  /** Not one of en, ru, uk. */
  INVALID_LOCALE = 'INVALID_LOCALE',
  /** The data collection consent checkbox is not checked. */
  DATA_CONSENT_REQUIRED = 'DATA_CONSENT_REQUIRED',
  /** passwordConfirmation differs from password. */
  PASSWORDS_DO_NOT_MATCH = 'PASSWORDS_DO_NOT_MATCH',
}
