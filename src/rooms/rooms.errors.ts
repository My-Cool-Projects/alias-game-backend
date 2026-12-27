import { ConflictException, NotFoundException } from '@nestjs/common';

import { ROOM_MAX_PLAYERS, ROOMS_ERROR_CODES } from './rooms.constants.js';

// The message is English text for developers; the frontend shows `code`.

/** No room has this code, or it is closed. */
export const roomNotFound = () =>
  new NotFoundException('Room not found', { errorCode: ROOMS_ERROR_CODES.roomNotFound });

/** The user is in another room: a player is in one room at a time. */
export const alreadyInRoom = () =>
  new ConflictException('You are already in a room', {
    errorCode: ROOMS_ERROR_CODES.alreadyInRoom,
  });

/** A game is running: players join a room only in its lobby. */
export const roomInGame = () =>
  new ConflictException('The room is playing a game', { errorCode: ROOMS_ERROR_CODES.roomInGame });

export const roomFull = () =>
  new ConflictException(`The room has ${ROOM_MAX_PLAYERS} players`, {
    errorCode: ROOMS_ERROR_CODES.roomFull,
  });

/** The user is not a player of this room. */
export const notInRoom = () =>
  new ConflictException('You are not in this room', { errorCode: ROOMS_ERROR_CODES.notInRoom });
