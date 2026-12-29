import { CurrentUser } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import { Controller, Get } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';

import { ErrorResponseDto, SIGNED_IN_UNAUTHORIZED_DESCRIPTION } from '../common/index.js';
import type { User } from '../users/user.entity.js';
import { PlayerStatsDto } from './dto/player-stats.dto.js';
import { StatsService } from './stats.service.js';

/** The signed-in player's own statistics; nobody else's (game rules, sections 14 and 17). */
@ApiTags('me')
@ApiBearerAuth()
// Any signed-in user, for their own statistics.
@Can.Anyone()
@Controller('me')
export class StatsController {
  constructor(private readonly stats: StatsService) {}

  @Get('stats')
  @ApiOperation({
    summary: "The signed-in player's statistics",
    description:
      'All zero before the first game with a result. A game counts a moment after its end: ' +
      'it is recorded in the background.',
  })
  @ApiOkResponse({ type: PlayerStatsDto })
  @ApiUnauthorizedResponse({
    type: ErrorResponseDto,
    description: SIGNED_IN_UNAUTHORIZED_DESCRIPTION,
  })
  async mine(@CurrentUser() user: User): Promise<PlayerStatsDto> {
    return await this.stats.findFor(user.id);
  }
}
