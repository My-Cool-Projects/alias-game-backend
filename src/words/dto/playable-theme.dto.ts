import { ApiProperty } from '@nestjs/swagger';

import type { PlayableTheme } from '../words.types.js';
import { WordCountsDto } from './admin-theme.dto.js';
import { ThemeTitlesDto } from './theme-titles.dto.js';

/** A theme a room can be created with. */
export class PlayableThemeDto {
  @ApiProperty({ type: 'integer', example: 1 })
  id!: number;

  @ApiProperty({ example: 'animals' })
  code!: string;

  /** In every interface language: the frontend shows the user's. */
  titles!: ThemeTitlesDto;

  /** Words per game language. */
  words!: WordCountsDto;

  static of(theme: PlayableTheme): PlayableThemeDto {
    return {
      id: theme.id,
      code: theme.code,
      titles: { ...theme.titles },
      words: { ...theme.words },
    };
  }
}
