import { ApiPropertyOptional } from '@nestjs/swagger';

import { Transform } from 'class-transformer';
import { IsIn, IsString, MaxLength, ValidateIf } from 'class-validator';

import {
  lengthCode,
  LOCALES,
  trimString,
  ValidationErrorCode,
  type Locale,
} from '../../common/index.js';
import {
  THEME_ID_MAX,
  WORD_ID_MAX,
  WORD_MAX_LENGTH,
  WORD_PAGE_DEFAULT,
  WORD_PAGE_MAX,
  WORD_STATUSES,
} from '../words.constants.js';
import type { WordStatus } from '../words.types.js';
import { IsId } from '../words.validation.js';

const present = (_: object, value: unknown) => value !== undefined;

/** GET /admin/words: every filter is optional. */
export class ListWordsQueryDto {
  /** Game language. */
  @ApiPropertyOptional({ enum: LOCALES })
  @ValidateIf(present)
  @IsIn(LOCALES, { message: ValidationErrorCode.INVALID_LOCALE })
  language?: Locale;

  @ApiPropertyOptional()
  @ValidateIf(present)
  @IsId(THEME_ID_MAX)
  themeId?: number;

  /** Part of the word, regardless of case. */
  @ApiPropertyOptional({ maxLength: WORD_MAX_LENGTH, example: 'cat' })
  @Transform(trimString)
  @ValidateIf(present)
  @IsString({ message: ValidationErrorCode.MUST_BE_STRING })
  @MaxLength(WORD_MAX_LENGTH, lengthCode('MAX', WORD_MAX_LENGTH))
  search?: string;

  /** live: new rooms can get them; retired: rooms created before still play them. */
  @ApiPropertyOptional({ enum: WORD_STATUSES, default: 'live' })
  @ValidateIf(present)
  @IsIn(WORD_STATUSES, { message: ValidationErrorCode.INVALID_WORD_STATUS })
  status?: WordStatus;

  /** `nextCursor` of the previous page. */
  @ApiPropertyOptional()
  @ValidateIf(present)
  @IsId(WORD_ID_MAX)
  after?: number;

  @ApiPropertyOptional({ maximum: WORD_PAGE_MAX, default: WORD_PAGE_DEFAULT, example: 50 })
  @ValidateIf(present)
  @IsId(WORD_PAGE_MAX)
  limit?: number;
}
