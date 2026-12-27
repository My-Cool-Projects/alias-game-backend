import { ConflictException, NotFoundException } from '@nestjs/common';

import { WORDS_ERROR_CODES } from './words.constants.js';

// The message is English text for developers; the frontend shows `code`.

export const themeNotFound = () =>
  new NotFoundException('Theme not found', { errorCode: WORDS_ERROR_CODES.themeNotFound });

/** Another theme has this code. */
export const themeCodeTaken = () =>
  new ConflictException('Theme code is already taken', {
    errorCode: WORDS_ERROR_CODES.themeCodeTaken,
  });

/** The theme has words, live or retired: it can only be turned off. */
export const themeHasWords = () =>
  new ConflictException('The theme has words', { errorCode: WORDS_ERROR_CODES.themeHasWords });

export const wordNotFound = () =>
  new NotFoundException('Word not found', { errorCode: WORDS_ERROR_CODES.wordNotFound });

/** The theme already has this word in this language, live, regardless of case. */
export const wordExists = () =>
  new ConflictException('The theme already has this word', {
    errorCode: WORDS_ERROR_CODES.wordExists,
  });

/** A retired word cannot change: add it again instead. */
export const wordRetired = () =>
  new ConflictException('The word is retired', { errorCode: WORDS_ERROR_CODES.wordRetired });
