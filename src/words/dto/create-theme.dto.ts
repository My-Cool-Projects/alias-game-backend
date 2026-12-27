import { ApiPropertyOptional } from '@nestjs/swagger';

import { Type } from 'class-transformer';
import { IsBoolean, IsObject, ValidateIf, ValidateNested } from 'class-validator';

import { ValidationErrorCode } from '../../common/index.js';
import { IsThemeCode } from '../words.validation.js';
import { ThemeTitlesDto } from './theme-titles.dto.js';

/** POST /admin/themes. */
export class CreateThemeDto {
  /** Unique; a stable identifier, the frontend shows the titles. */
  @IsThemeCode()
  code!: string;

  @IsObject({ message: ValidationErrorCode.MUST_BE_OBJECT })
  @ValidateNested()
  @Type(() => ThemeTitlesDto)
  titles!: ThemeTitlesDto;

  /** False: not offered for new rooms yet, e.g. while its words are being added. */
  @ApiPropertyOptional({ default: true })
  @ValidateIf((_, value) => value !== undefined)
  @IsBoolean({ message: ValidationErrorCode.MUST_BE_BOOLEAN })
  isActive?: boolean;
}
