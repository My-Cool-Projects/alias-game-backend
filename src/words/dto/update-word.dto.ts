import { ApiPropertyOptional } from '@nestjs/swagger';

import { IsString, ValidateIf } from 'class-validator';

import { ValidationErrorCode } from '../../common/index.js';
import { THEME_ID_MAX, WORD_MAX_LENGTH } from '../words.constants.js';
import { IsId } from '../words.validation.js';

/**
 * PATCH /admin/words/{id}: at least one field. A field left out stays as it
 * is; `null` is refused. The language of a word does not change.
 */
export class UpdateWordDto {
  /** The new spelling, 1-64 characters after trimming, in the letters of the language. */
  @ApiPropertyOptional({ maxLength: WORD_MAX_LENGTH, example: 'ice cream' })
  @ValidateIf((_, value) => value !== undefined)
  @IsString({ message: ValidationErrorCode.MUST_BE_STRING })
  text?: string;

  // IsId() documents the field as required: here it is optional.
  @ApiPropertyOptional()
  @ValidateIf((_, value) => value !== undefined)
  @IsId(THEME_ID_MAX)
  themeId?: number;
}
