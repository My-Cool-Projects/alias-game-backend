import { ApiPropertyOptional } from '@nestjs/swagger';

import { ValidateIf } from 'class-validator';

import { IsThemeTitle } from '../words.validation.js';

/** The title of a theme in each interface language. */
export class ThemeTitlesDto {
  @IsThemeTitle()
  en!: string;

  @IsThemeTitle()
  ru!: string;

  @IsThemeTitle()
  uk!: string;
}

/** Titles to change; a language left out keeps its title. */
export class UpdateThemeTitlesDto {
  // IsThemeTitle() documents the field as required: here it is optional.
  @ApiPropertyOptional()
  @ValidateIf((_, value) => value !== undefined)
  @IsThemeTitle()
  en?: string;

  @ApiPropertyOptional()
  @ValidateIf((_, value) => value !== undefined)
  @IsThemeTitle()
  ru?: string;

  @ApiPropertyOptional()
  @ValidateIf((_, value) => value !== undefined)
  @IsThemeTitle()
  uk?: string;
}
