import { CurrentUser } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';

import { ErrorResponseDto, SIGNED_IN_UNAUTHORIZED_DESCRIPTION } from '../common/index.js';
import type { User } from '../users/user.entity.js';
import { CreateRoomDto } from './dto/create-room.dto.js';
import { RoomCodeParamDto } from './dto/room-code-param.dto.js';
import { RoomDto } from './dto/room.dto.js';
import { ROOM_MAX_PLAYERS, TARGET_SCORE_DEFAULT } from './rooms.constants.js';
import { RoomsService } from './rooms.service.js';

const CODE_INVALID_DESCRIPTION =
  'code VALIDATION_FAILED: `code` is not 8 characters of A-Z and 2-9 without 0/O, 1/I/L ' +
  '(INVALID_ROOM_CODE).';
const ROOM_NOT_FOUND_DESCRIPTION = 'code ROOM_NOT_FOUND: no room has this code, or it is closed.';

/** Rooms: create one, look it up by code, join and leave it. */
@ApiTags('rooms')
@ApiBearerAuth()
// Any signed-in user: every player can create and join rooms. The service
// checks membership where it matters (leave).
@Can.Anyone()
@Controller('rooms')
export class RoomsController {
  constructor(private readonly rooms: RoomsService) {}

  @Post()
  @ApiOperation({
    summary: 'Create a room',
    description:
      'The user becomes its host and first player, without a team. The scoring rules are ' +
      `copied from the defaults. \`targetScore\` left out is ${TARGET_SCORE_DEFAULT}.`,
  })
  @ApiCreatedResponse({ type: RoomDto })
  @ApiBadRequestResponse({
    type: ErrorResponseDto,
    description:
      'code VALIDATION_FAILED; `details` lists `{ field, code }`, with codes such as ' +
      'INVALID_LOCALE, MUST_BE_INTEGER, OUT_OF_RANGE, INVALID_ROUND_SECONDS, or ' +
      'THEME_NOT_PLAYABLE for a `themeId` that is not an active theme with words in `language`.',
  })
  @ApiUnauthorizedResponse({
    type: ErrorResponseDto,
    description: SIGNED_IN_UNAUTHORIZED_DESCRIPTION,
  })
  @ApiConflictResponse({
    type: ErrorResponseDto,
    description: 'code ALREADY_IN_ROOM: the user is in a room; they leave it first.',
  })
  @ApiServiceUnavailableResponse({
    type: ErrorResponseDto,
    description:
      'code MAINTENANCE_MODE: the server is under maintenance; no room is created until it ends.',
  })
  async create(@CurrentUser() user: User, @Body() body: CreateRoomDto): Promise<RoomDto> {
    const room = await this.rooms.create(user.id, {
      language: body.language,
      themeId: body.themeId,
      roundSeconds: body.roundSeconds,
      targetScore: body.targetScore ?? TARGET_SCORE_DEFAULT,
    });
    return RoomDto.of(room);
  }

  @Get(':code')
  @ApiOperation({
    summary: 'A room by its code',
    description: 'Any signed-in user may look, e.g. before joining from a link.',
  })
  @ApiOkResponse({ type: RoomDto })
  @ApiBadRequestResponse({ type: ErrorResponseDto, description: CODE_INVALID_DESCRIPTION })
  @ApiUnauthorizedResponse({
    type: ErrorResponseDto,
    description: SIGNED_IN_UNAUTHORIZED_DESCRIPTION,
  })
  @ApiNotFoundResponse({ type: ErrorResponseDto, description: ROOM_NOT_FOUND_DESCRIPTION })
  async get(@Param() params: RoomCodeParamDto): Promise<RoomDto> {
    return RoomDto.of(await this.rooms.get(params.code));
  }

  @Post(':code/join')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Join a room',
    description:
      'Only in the lobby; the player joins without a team. A player of the room gets the ' +
      'room again, so a repeated request changes nothing.',
  })
  @ApiOkResponse({ type: RoomDto })
  @ApiBadRequestResponse({ type: ErrorResponseDto, description: CODE_INVALID_DESCRIPTION })
  @ApiUnauthorizedResponse({
    type: ErrorResponseDto,
    description: SIGNED_IN_UNAUTHORIZED_DESCRIPTION,
  })
  @ApiNotFoundResponse({ type: ErrorResponseDto, description: ROOM_NOT_FOUND_DESCRIPTION })
  @ApiConflictResponse({
    type: ErrorResponseDto,
    description:
      'code ALREADY_IN_ROOM: the user is in another room. code ROOM_IN_GAME: a game is ' +
      'running that the user does not play (a player who left it may join again). ' +
      `code ROOM_FULL: the room has ${ROOM_MAX_PLAYERS} players.`,
  })
  async join(@CurrentUser() user: User, @Param() params: RoomCodeParamDto): Promise<RoomDto> {
    return RoomDto.of(await this.rooms.join(user.id, params.code));
  }

  @Post(':code/leave')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Leave a room',
    description:
      'When the host leaves, the player who joined first becomes the host. The room closes ' +
      'when its last player leaves.',
  })
  @ApiNoContentResponse({ description: 'The user left the room.' })
  @ApiBadRequestResponse({ type: ErrorResponseDto, description: CODE_INVALID_DESCRIPTION })
  @ApiUnauthorizedResponse({
    type: ErrorResponseDto,
    description: SIGNED_IN_UNAUTHORIZED_DESCRIPTION,
  })
  @ApiNotFoundResponse({ type: ErrorResponseDto, description: ROOM_NOT_FOUND_DESCRIPTION })
  @ApiConflictResponse({
    type: ErrorResponseDto,
    description: 'code NOT_IN_ROOM: the user is not a player of this room.',
  })
  async leave(@CurrentUser() user: User, @Param() params: RoomCodeParamDto): Promise<void> {
    await this.rooms.leave(user.id, params.code);
  }
}
