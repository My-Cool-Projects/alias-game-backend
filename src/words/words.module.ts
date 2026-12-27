import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { DictionaryImportService } from './dictionary-import.service.js';
import { ThemeTranslation } from './theme-translation.entity.js';
import { Theme } from './theme.entity.js';
import { Word } from './word.entity.js';
import { WordsRepository } from './words.repository.js';

/** The dictionary: themes and the words of each game language. */
@Module({
  imports: [TypeOrmModule.forFeature([Theme, ThemeTranslation, Word])],
  providers: [WordsRepository, DictionaryImportService],
  exports: [DictionaryImportService],
})
export class WordsModule {}
