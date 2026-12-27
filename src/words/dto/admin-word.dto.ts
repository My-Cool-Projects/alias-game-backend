import { ApiProperty } from '@nestjs/swagger';

import { LOCALES, type Locale } from '../../common/index.js';
import type { Word } from '../word.entity.js';

/** A word as the admin routes return it. */
export class AdminWordDto {
  @ApiProperty({ type: 'integer', example: 1 })
  id!: number;

  @ApiProperty({ type: 'integer', example: 1 })
  themeId!: number;

  @ApiProperty({ enum: LOCALES, description: 'Game language.', example: 'en' })
  language!: Locale;

  /** As the explainer sees it. */
  @ApiProperty({ example: 'ice cream' })
  text!: string;

  addedAt!: Date;

  /** When the word left the dictionary; null for a live word. */
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  retiredAt!: Date | null;

  static of(word: Word): AdminWordDto {
    return {
      id: word.id,
      themeId: word.themeId,
      language: word.language,
      text: word.text,
      addedAt: word.addedAt,
      retiredAt: word.retiredAt,
    };
  }
}

/** A page of words, by id. */
export class WordPageDto {
  items!: AdminWordDto[];

  /** `after` of the next page; null on the last one. */
  @ApiProperty({ type: 'integer', nullable: true, example: null })
  nextCursor!: number | null;
}

/** What POST /admin/words did. */
export class AddedWordsDto {
  /** In the order of the request. */
  added!: AdminWordDto[];

  /**
   * Words not added, normalized: already live in the theme (regardless of
   * case) or repeated in the request. Sending the same words again is safe.
   */
  @ApiProperty({ type: [String], example: ['cat'] })
  skipped!: string[];
}
