import { Can } from '@nestjs/authorization';
import { Controller, Get, Query } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';

import { ErrorResponseDto, SIGNED_IN_UNAUTHORIZED_DESCRIPTION } from '../common/index.js';
import { ListThemesQueryDto } from './dto/list-themes-query.dto.js';
import { PlayableThemeDto } from './dto/playable-theme.dto.js';
import { ThemesService } from './themes.service.js';

/** Themes for creating a room. */
@ApiTags('themes')
@ApiBearerAuth()
// Any signed-in user: every player can create a room.
@Can.Anyone()
@Controller('themes')
export class ThemesController {
  constructor(private readonly themes: ThemesService) {}

  @Get()
  @ApiOperation({
    summary: 'Themes a room can be created with',
    description:
      'Active themes that have words, by code; with `language`, only those with words in ' +
      'that game language.',
  })
  @ApiOkResponse({ type: [PlayableThemeDto] })
  @ApiBadRequestResponse({
    type: ErrorResponseDto,
    description: 'code VALIDATION_FAILED: `language` is not en, ru or uk (INVALID_LOCALE).',
  })
  @ApiUnauthorizedResponse({
    type: ErrorResponseDto,
    description: SIGNED_IN_UNAUTHORIZED_DESCRIPTION,
  })
  async list(@Query() query: ListThemesQueryDto): Promise<PlayableThemeDto[]> {
    return (await this.themes.listPlayable(query.language)).map((theme) =>
      PlayableThemeDto.of(theme),
    );
  }
}
