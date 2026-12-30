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

/** No round runs: it is ready, paused or over, or its deadline has passed by the server's clock. */
export const roundNotActive = () =>
  new ConflictException('No round is running', { errorCode: GAME_ERROR_CODES.roundNotActive });

/** A player of the other team, or one who left the game, wrote during the round: they only read. */
export const notYourTurn = () =>
  new ForbiddenException("It is not your team's turn", {
    errorCode: GAME_ERROR_CODES.notYourTurn,
  });

/** The explainer used the round's skips (the room's skipLimit). */
export const skipLimit = () =>
  new ConflictException('No skip is left in this round', {
    errorCode: GAME_ERROR_CODES.skipLimit,
  });

/** The word the explainer meant to skip is off the screen: guessed or skipped meanwhile. */
export const wordChanged = () =>
  new ConflictException('Another word is on the screen', {
    errorCode: GAME_ERROR_CODES.wordChanged,
  });

/** The game waits for a team to have two connected players again. */
export const gamePaused = () =>
  new ConflictException('The game is paused', { errorCode: GAME_ERROR_CODES.gamePaused });
