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
  Query,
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
import { AddWordsDto } from './dto/add-words.dto.js';
import { AddedWordsDto, AdminWordDto, WordPageDto } from './dto/admin-word.dto.js';
import { ListWordsQueryDto } from './dto/list-words-query.dto.js';
import { UpdateWordDto } from './dto/update-word.dto.js';
import { WordIdParamDto } from './dto/word-id-param.dto.js';
import { WORD_PAGE_DEFAULT } from './words.constants.js';
import { WordsService } from './words.service.js';

const WORD_CODES =
  'MUST_NOT_BE_EMPTY, MAX_STRING_LENGTH_64, INVALID_WORD_CHARACTERS (not the letters of the ' +
  'game language)';
const ID_DESCRIPTION =
  'code VALIDATION_FAILED: `id` is not an integer (MUST_BE_INTEGER) or out of range (OUT_OF_RANGE).';
const NOT_FOUND_DESCRIPTION = 'code WORD_NOT_FOUND: no word with this id.';

/** Words of the dictionary: admins only. */
@ApiTags('admin')
@ApiBearerAuth()
@ApiUnauthorizedResponse({
  type: ErrorResponseDto,
  description: SIGNED_IN_UNAUTHORIZED_DESCRIPTION,
})
@Roles('admin')
@Controller('admin/words')
export class AdminWordsController {
  constructor(private readonly words: WordsService) {}

  @Get()
  @ApiOperation({
    summary: 'List words',
    description:
      'By id, a page at a time: pass `nextCursor` as `after` for the next page. Live words ' +
      'unless `status` says otherwise.',
  })
  @ApiOkResponse({ type: WordPageDto })
  @ApiBadRequestResponse({
    type: ErrorResponseDto,
    description:
      'code VALIDATION_FAILED; `details` lists `{ field, code }`, with codes such as ' +
      'INVALID_LOCALE, INVALID_WORD_STATUS, MUST_BE_INTEGER, OUT_OF_RANGE, MAX_STRING_LENGTH_64.',
  })
  async list(@Query() query: ListWordsQueryDto): Promise<WordPageDto> {
    const page = await this.words.list({
      language: query.language,
      themeId: query.themeId,
      search: query.search,
      status: query.status ?? 'live',
      after: query.after,
      limit: query.limit ?? WORD_PAGE_DEFAULT,
    });
    return { items: page.items.map((word) => AdminWordDto.of(word)), nextCursor: page.nextCursor };
  }

  @Post()
  @ApiOperation({
    summary: 'Add words to a theme',
    description:
      'Up to 500 words of one theme and game language, also to a theme turned off. Words the ' +
      'theme already has live (regardless of case) are skipped, so a retried request is safe.',
  })
  @ApiCreatedResponse({ type: AddedWordsDto })
  @ApiBadRequestResponse({
    type: ErrorResponseDto,
    description:
      'code VALIDATION_FAILED, nothing added; `details` lists `{ field, code }`: for a word, ' +
      `\`field\` is \`texts.<index>\` and the code ${WORD_CODES}; else codes such as ` +
      'MUST_BE_ARRAY, ARRAY_MIN_SIZE_1, ARRAY_MAX_SIZE_500, INVALID_LOCALE, OUT_OF_RANGE.',
  })
  @ApiNotFoundResponse({ type: ErrorResponseDto, description: 'code THEME_NOT_FOUND.' })
  async add(@Body() body: AddWordsDto): Promise<AddedWordsDto> {
    const result = await this.words.add({
      themeId: body.themeId,
      language: body.language,
      texts: body.texts,
    });
    return { added: result.added.map((word) => AdminWordDto.of(word)), skipped: result.skipped };
  }

  @Patch(':id')
  @ApiOperation({
    summary: 'Change the spelling or theme of a word',
    description:
      'Retires the word and adds a new one, so rooms already created keep the old word: the ' +
      'answer has a new id. Unchanged values change nothing (same id). Send at least one field.',
  })
  @ApiOkResponse({ type: AdminWordDto })
  @ApiBadRequestResponse({
    type: ErrorResponseDto,
    description:
      `code VALIDATION_FAILED: \`text\` with ${WORD_CODES}; NOTHING_TO_UPDATE with \`field\` ` +
      `"" for a body without fields. ${ID_DESCRIPTION}`,
  })
  @ApiNotFoundResponse({
    type: ErrorResponseDto,
    description: `${NOT_FOUND_DESCRIPTION} code THEME_NOT_FOUND: no theme \`themeId\`.`,
  })
  @ApiConflictResponse({
    type: ErrorResponseDto,
    description:
      'code WORD_EXISTS: the theme already has this word live. code WORD_RETIRED: the word ' +
      'is retired; add it again instead.',
  })
  async update(
    @Param() { id }: WordIdParamDto,
    @Body() body: UpdateWordDto,
  ): Promise<AdminWordDto> {
    return AdminWordDto.of(await this.words.update(id, { text: body.text, themeId: body.themeId }));
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Retire a word',
    description:
      'New rooms no longer get it; rooms created before keep it. A retired word answers 204 too.',
  })
  @ApiNoContentResponse({ description: 'Retired.' })
  @ApiBadRequestResponse({ type: ErrorResponseDto, description: ID_DESCRIPTION })
  @ApiNotFoundResponse({ type: ErrorResponseDto, description: NOT_FOUND_DESCRIPTION })
  async retire(@Param() { id }: WordIdParamDto): Promise<void> {
    await this.words.retire(id);
  }
}
