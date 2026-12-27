import { applyDecorators } from '@nestjs/common';
import { ApiProperty } from '@nestjs/swagger';

import { Transform, Type } from 'class-transformer';
import { IsInt, IsNotEmpty, IsString, Matches, MaxLength } from 'class-validator';

import { IntInRange, lengthCode, trimString, ValidationErrorCode } from '../common/index.js';
import {
  THEME_CODE_MAX_LENGTH,
  THEME_CODE_PATTERN,
  THEME_TITLE_MAX_LENGTH,
} from './words.constants.js';

/**
 * Validation of dictionary fields in request bodies and paths, the same in
 * every DTO. The OpenAPI schema is set here too, since the Swagger plugin
 * cannot see rules inside a composed decorator.
 */

const mustBeString = { message: ValidationErrorCode.MUST_BE_STRING };

/** Trimmed; lower-case Latin letters and digits in hyphen-separated parts. */
export const IsThemeCode = () =>
  applyDecorators(
    ApiProperty({
      maxLength: THEME_CODE_MAX_LENGTH,
      pattern: THEME_CODE_PATTERN,
      example: 'sci-fi',
    }),
    Transform(trimString),
    IsString(mustBeString),
    MaxLength(THEME_CODE_MAX_LENGTH, lengthCode('MAX', THEME_CODE_MAX_LENGTH)),
    Matches(new RegExp(THEME_CODE_PATTERN), { message: ValidationErrorCode.INVALID_THEME_CODE }),
  );

/** Trimmed, any characters. */
export const IsThemeTitle = () =>
  applyDecorators(
    ApiProperty({ minLength: 1, maxLength: THEME_TITLE_MAX_LENGTH, example: 'Animals' }),
    Transform(trimString),
    IsString(mustBeString),
    IsNotEmpty({ message: ValidationErrorCode.MUST_NOT_BE_EMPTY }),
    MaxLength(THEME_TITLE_MAX_LENGTH, lengthCode('MAX', THEME_TITLE_MAX_LENGTH)),
  );

/** A database id from the path or the query: an integer from 1 to `max`. */
export const IsId = (max: number) =>
  applyDecorators(
    ApiProperty({ type: 'integer', minimum: 1, maximum: max, example: 1 }),
    Type(() => Number),
    IsInt({ message: ValidationErrorCode.MUST_BE_INTEGER }),
    IntInRange(1, max),
  );
