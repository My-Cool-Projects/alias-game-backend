import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';

import {
  ROOM_MAX_PLAYERS,
  ROOMS_ERROR_CODES,
  TEAM_MAX_PLAYERS,
  TEAM_MIN_PLAYERS,
} from './rooms.constants.js';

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

/** The team the player picked has the most players a team can have. */
export const teamFull = () =>
  new ConflictException(`The team has ${TEAM_MAX_PLAYERS} players`, {
    errorCode: ROOMS_ERROR_CODES.teamFull,
  });

/** A player of the room who is not its host asked for a host right. */
export const notHost = () =>
  new ForbiddenException('Only the host may do this', { errorCode: ROOMS_ERROR_CODES.notHost });

/** The player the host named is not in the room. */
export const playerNotFound = () =>
  new NotFoundException('No such player in the room', {
    errorCode: ROOMS_ERROR_CODES.playerNotFound,
  });

/** The host named themselves: they leave the room instead. */
export const cannotKickSelf = () =>
  new ConflictException('The host cannot remove themselves; leave the room instead', {
    errorCode: ROOMS_ERROR_CODES.cannotKickSelf,
  });

/** The host started the game while a player of the room has no team. */
export const playerWithoutTeam = () =>
  new ConflictException('Every player must be in a team', {
    errorCode: ROOMS_ERROR_CODES.playerWithoutTeam,
  });

/** The host started the game while a team has fewer than TEAM_MIN_PLAYERS. */
export const teamTooSmall = () =>
  new ConflictException(`Each team needs at least ${TEAM_MIN_PLAYERS} players`, {
    errorCode: ROOMS_ERROR_CODES.teamTooSmall,
  });
