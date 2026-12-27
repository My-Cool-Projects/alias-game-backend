import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

import { IsIn, IsInt, ValidateIf } from 'class-validator';

import { IntInRange, LOCALES, ValidationErrorCode, type Locale } from '../../common/index.js';
import { THEME_ID_MAX } from '../../words/words.constants.js';
import {
  ROUND_SECONDS,
  TARGET_SCORE_DEFAULT,
  TARGET_SCORE_MAX,
  TARGET_SCORE_MIN,
} from '../rooms.constants.js';
import type { RoundSeconds } from '../rooms.types.js';

/** POST /rooms: the settings of the new room. */
export class CreateRoomDto {
  /** The game language, independent of the interface language. */
  @ApiProperty({ enum: LOCALES, example: 'ru' })
  @IsIn(LOCALES, { message: ValidationErrorCode.INVALID_LOCALE })
  language!: Locale;

  /** A theme from GET /themes with words in `language`. */
  @ApiProperty({ type: 'integer', minimum: 1, maximum: THEME_ID_MAX, example: 1 })
  @IsInt({ message: ValidationErrorCode.MUST_BE_INTEGER })
  @IntInRange(1, THEME_ID_MAX)
  themeId!: number;

  /** Seconds of one round. */
  @ApiProperty({ type: 'integer', enum: ROUND_SECONDS, example: 60 })
  @IsIn(ROUND_SECONDS, { message: ValidationErrorCode.INVALID_ROUND_SECONDS })
  roundSeconds!: RoundSeconds;

  /** The score that wins. */
  @ApiPropertyOptional({
    type: 'integer',
    minimum: TARGET_SCORE_MIN,
    maximum: TARGET_SCORE_MAX,
    default: TARGET_SCORE_DEFAULT,
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsInt({ message: ValidationErrorCode.MUST_BE_INTEGER })
  @IntInRange(TARGET_SCORE_MIN, TARGET_SCORE_MAX)
  targetScore?: number;
}
