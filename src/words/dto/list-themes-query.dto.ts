import { ApiPropertyOptional } from '@nestjs/swagger';

import { IsIn, ValidateIf } from 'class-validator';

import { LOCALES, ValidationErrorCode, type Locale } from '../../common/index.js';

/** GET /themes. */
export class ListThemesQueryDto {
  /** Game language: only themes with words in it. Left out: themes with words in any. */
  @ApiPropertyOptional({ enum: LOCALES, example: 'ru' })
  @ValidateIf((_, value) => value !== undefined)
  @IsIn(LOCALES, { message: ValidationErrorCode.INVALID_LOCALE })
  language?: Locale;
}
