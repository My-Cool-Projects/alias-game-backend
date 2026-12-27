import { ApiProperty } from '@nestjs/swagger';

import { ArrayMaxSize, ArrayMinSize, IsArray, IsIn, IsString } from 'class-validator';

import { LOCALES, ValidationErrorCode, type Locale } from '../../common/index.js';
import { THEME_ID_MAX, WORD_MAX_LENGTH, WORDS_PER_REQUEST_MAX } from '../words.constants.js';
import { IsId } from '../words.validation.js';

/** POST /admin/words: words of one theme and game language. */
export class AddWordsDto {
  @IsId(THEME_ID_MAX)
  themeId!: number;

  /** Game language. */
  @ApiProperty({ enum: LOCALES, example: 'en' })
  @IsIn(LOCALES, { message: ValidationErrorCode.INVALID_LOCALE })
  language!: Locale;

  /**
   * Words or phrases, 1-64 characters each after trimming, in the letters of
   * the language. All are checked before any is added: a bad word answers 400
   * with `field` `texts.<index>`, and nothing is added.
   */
  @ApiProperty({
    type: [String],
    minItems: 1,
    maxItems: WORDS_PER_REQUEST_MAX,
    items: { type: 'string', maxLength: WORD_MAX_LENGTH },
    example: ['cat', 'ice cream'],
  })
  @IsArray({ message: ValidationErrorCode.MUST_BE_ARRAY })
  @ArrayMinSize(1, { message: ValidationErrorCode.ARRAY_MIN_SIZE_1 })
  @ArrayMaxSize(WORDS_PER_REQUEST_MAX, { message: ValidationErrorCode.ARRAY_MAX_SIZE_500 })
  @IsString({ each: true, message: ValidationErrorCode.MUST_BE_STRING })
  texts!: string[];
}
