import { CurrentUser } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import { Controller, Get, HttpStatus, Res } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';

import type { Response } from 'express';

import { ErrorResponseDto, SIGNED_IN_UNAUTHORIZED_DESCRIPTION } from '../common/index.js';
import type { User } from '../users/user.entity.js';
import { RoomDto } from './dto/room.dto.js';
import { RoomsService } from './rooms.service.js';

/** The room of the signed-in user. */
@ApiTags('me')
@ApiBearerAuth()
// Any signed-in user, for their own room.
@Can.Anyone()
@Controller('me/room')
export class MeRoomController {
  constructor(private readonly rooms: RoomsService) {}

  @Get()
  @ApiOperation({
    summary: 'The room the signed-in user is in',
    description: 'E.g. after a page reload: the client goes back to the room.',
  })
  @ApiOkResponse({ type: RoomDto })
  @ApiNoContentResponse({ description: 'The user is in no room.' })
  @ApiUnauthorizedResponse({
    type: ErrorResponseDto,
    description: SIGNED_IN_UNAUTHORIZED_DESCRIPTION,
  })
  async get(
    @CurrentUser() user: User,
    @Res({ passthrough: true }) response: Response,
  ): Promise<RoomDto | undefined> {
    const room = await this.rooms.findOfUser(user.id);
    if (!room) {
      response.status(HttpStatus.NO_CONTENT);
      return undefined;
    }
    return RoomDto.of(room);
  }
}
