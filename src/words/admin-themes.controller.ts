import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';

import { Roles } from '../auth/roles.decorator.js';
import { ErrorResponseDto, SIGNED_IN_UNAUTHORIZED_DESCRIPTION } from '../common/index.js';
import { AdminThemeDto } from './dto/admin-theme.dto.js';
import { CreateThemeDto } from './dto/create-theme.dto.js';
import { ThemeIdParamDto } from './dto/theme-id-param.dto.js';
import { UpdateThemeDto } from './dto/update-theme.dto.js';
import { ThemesService } from './themes.service.js';

const VALIDATION_DESCRIPTION =
  'code VALIDATION_FAILED; `details` lists `{ field, code }`, with codes such as ' +
  'INVALID_THEME_CODE, MAX_STRING_LENGTH_40, MUST_NOT_BE_EMPTY (`titles.ru`), ' +
  'MAX_STRING_LENGTH_80, MUST_BE_OBJECT, MUST_BE_BOOLEAN, PROPERTY_NOT_ALLOWED.';
const ID_DESCRIPTION =
  'code VALIDATION_FAILED: `id` is not an integer (MUST_BE_INTEGER) or out of range (OUT_OF_RANGE).';
const NOT_FOUND_DESCRIPTION = 'code THEME_NOT_FOUND: no theme with this id.';
const CODE_TAKEN_DESCRIPTION = 'code THEME_CODE_TAKEN: another theme has this code.';

/** Themes of the dictionary: admins only. */
@ApiTags('admin')
@ApiBearerAuth()
@ApiUnauthorizedResponse({
  type: ErrorResponseDto,
  description: SIGNED_IN_UNAUTHORIZED_DESCRIPTION,
})
@Roles('admin')
@Controller('admin/themes')
export class AdminThemesController {
  constructor(private readonly themes: ThemesService) {}

  @Get()
  @ApiOperation({
    summary: 'List every theme',
    description: 'Active and turned off, by code, with their titles and live word counts.',
  })
  @ApiOkResponse({ type: [AdminThemeDto] })
  async list(): Promise<AdminThemeDto[]> {
    return (await this.themes.list()).map((theme) => AdminThemeDto.of(theme));
  }

  @Post()
  @ApiOperation({
    summary: 'Create a theme',
    description: 'With its title in every interface language.',
  })
  @ApiCreatedResponse({ type: AdminThemeDto })
  @ApiBadRequestResponse({ type: ErrorResponseDto, description: VALIDATION_DESCRIPTION })
  @ApiConflictResponse({ type: ErrorResponseDto, description: CODE_TAKEN_DESCRIPTION })
  async create(@Body() body: CreateThemeDto): Promise<AdminThemeDto> {
    const theme = await this.themes.create({
      code: body.code,
      isActive: body.isActive ?? true,
      titles: { en: body.titles.en, ru: body.titles.ru, uk: body.titles.uk },
    });
    return AdminThemeDto.of(theme);
  }

  @Patch(':id')
  @ApiOperation({
    summary: 'Change a theme',
    description:
      'Its code, some of its titles, or whether new rooms are offered it. Send at least one ' +
      'field (NOTHING_TO_UPDATE otherwise). Rooms already created keep their words.',
  })
  @ApiOkResponse({ type: AdminThemeDto })
  @ApiBadRequestResponse({
    type: ErrorResponseDto,
    description: `${VALIDATION_DESCRIPTION} NOTHING_TO_UPDATE with \`field\` "" for a body without fields. ${ID_DESCRIPTION}`,
  })
  @ApiNotFoundResponse({ type: ErrorResponseDto, description: NOT_FOUND_DESCRIPTION })
  @ApiConflictResponse({ type: ErrorResponseDto, description: CODE_TAKEN_DESCRIPTION })
  async update(
    @Param() { id }: ThemeIdParamDto,
    @Body() body: UpdateThemeDto,
  ): Promise<AdminThemeDto> {
    const theme = await this.themes.update(id, {
      code: body.code,
      isActive: body.isActive,
      titles: body.titles && { en: body.titles.en, ru: body.titles.ru, uk: body.titles.uk },
    });
    return AdminThemeDto.of(theme);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Delete a theme without words',
    description: 'A theme with words, live or retired, cannot be deleted: turn it off instead.',
  })
  @ApiNoContentResponse({ description: 'Deleted, with its titles.' })
  @ApiBadRequestResponse({ type: ErrorResponseDto, description: ID_DESCRIPTION })
  @ApiNotFoundResponse({ type: ErrorResponseDto, description: NOT_FOUND_DESCRIPTION })
  @ApiConflictResponse({
    type: ErrorResponseDto,
    description: 'code THEME_HAS_WORDS: the theme has words; set `isActive` to false instead.',
  })
  async delete(@Param() { id }: ThemeIdParamDto): Promise<void> {
    await this.themes.delete(id);
  }
}
