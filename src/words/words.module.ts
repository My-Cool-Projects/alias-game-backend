import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { ThemeTranslation } from './theme-translation.entity.js';
import { Theme } from './theme.entity.js';
import { Word } from './word.entity.js';

/** The dictionary: themes and the words of each game language. */
@Module({
  imports: [TypeOrmModule.forFeature([Theme, ThemeTranslation, Word])],
})
export class WordsModule {}
