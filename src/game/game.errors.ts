import { ConflictException } from '@nestjs/common';

import { GAME_ERROR_CODES } from './game.constants.js';

// The message is English text for developers; the frontend shows `code`.

/**
 * The room's theme has no word in the dictionary version the room plays
 * (words added after the room was created are not in it): pick another theme.
 */
export const noWords = () =>
  new ConflictException('The theme has no words for this room', {
    errorCode: GAME_ERROR_CODES.noWords,
  });
