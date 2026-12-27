import { randomInt } from 'node:crypto';

import { ROOM_CODE_ALPHABET, ROOM_CODE_LENGTH } from './rooms.constants.js';

/**
 * A random room code, e.g. `K7P2QX9M`. From crypto.randomInt: a code cannot
 * be guessed from the codes of other rooms.
 */
export function generateRoomCode(): string {
  let code = '';
  for (let index = 0; index < ROOM_CODE_LENGTH; index++) {
    code += ROOM_CODE_ALPHABET[randomInt(ROOM_CODE_ALPHABET.length)];
  }
  return code;
}
