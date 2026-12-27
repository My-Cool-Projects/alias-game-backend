import { ApiPropertyOptional } from '@nestjs/swagger';

import { Type } from 'class-transformer';
import { IsBoolean, IsObject, ValidateIf, ValidateNested } from 'class-validator';

import { ValidationErrorCode } from '../../common/index.js';
import { IsThemeCode } from '../words.validation.js';
import { UpdateThemeTitlesDto } from './theme-titles.dto.js';

/**
 * PATCH /admin/themes/{id}: the fields to change, at least one. A field left
 * out stays as it is; `null` is refused.
 */
export class UpdateThemeDto {
  // IsThemeCode() documents the field as required: here it is optional.
  @ApiPropertyOptional()
  @ValidateIf((_, value) => value !== undefined)
  @IsThemeCode()
  code?: string;

  @ValidateIf((_, value) => value !== undefined)
  @IsObject({ message: ValidationErrorCode.MUST_BE_OBJECT })
  @ValidateNested()
  @Type(() => UpdateThemeTitlesDto)
  titles?: UpdateThemeTitlesDto;

  /** False: not offered for new rooms. Rooms created before keep the theme. */
  @ValidateIf((_, value) => value !== undefined)
  @IsBoolean({ message: ValidationErrorCode.MUST_BE_BOOLEAN })
  isActive?: boolean;
}
