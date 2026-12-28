import { ConflictException, ForbiddenException } from '@nestjs/common';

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

/** The room plays no game: it is in its lobby, or its game has ended. */
export const gameNotRunning = () =>
  new ConflictException('No game is running in this room', {
    errorCode: GAME_ERROR_CODES.gameNotRunning,
  });

/** Only the explainer of the round may do this. */
export const notExplainer = () =>
  new ForbiddenException('Only the explainer of the round may do this', {
    errorCode: GAME_ERROR_CODES.notExplainer,
  });

/** The round is not waiting for its start: it runs already, or is paused. */
export const roundNotReady = () =>
  new ConflictException('The round is not ready to start', {
    errorCode: GAME_ERROR_CODES.roundNotReady,
  });
