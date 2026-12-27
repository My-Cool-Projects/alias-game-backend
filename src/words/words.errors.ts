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
