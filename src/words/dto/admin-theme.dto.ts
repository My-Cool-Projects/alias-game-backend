import { ApiProperty } from '@nestjs/swagger';

import type { AdminTheme } from '../words.types.js';
import { ThemeTitlesDto } from './theme-titles.dto.js';

/** How many live words a theme has in each game language. */
export class WordCountsDto {
  @ApiProperty({ type: 'integer', example: 100 })
  en!: number;

  @ApiProperty({ type: 'integer', example: 100 })
  ru!: number;

  @ApiProperty({ type: 'integer', example: 100 })
  uk!: number;
}

/** A theme as the admin routes return it. */
export class AdminThemeDto {
  @ApiProperty({ type: 'integer', example: 1 })
  id!: number;

  @ApiProperty({ example: 'animals' })
  code!: string;

  /** False: not offered for new rooms. */
  isActive!: boolean;

  titles!: ThemeTitlesDto;

  /** Live words: the ones new rooms can get. */
  liveWords!: WordCountsDto;

  static of(theme: AdminTheme): AdminThemeDto {
    return {
      id: theme.id,
      code: theme.code,
      isActive: theme.isActive,
      titles: { ...theme.titles },
      liveWords: { ...theme.liveWords },
    };
  }
}
