import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { AdminThemesController } from './admin-themes.controller.js';
import { ThemeTranslation } from './theme-translation.entity.js';
import { Theme } from './theme.entity.js';
import { ThemesRepository } from './themes.repository.js';
import { ThemesService } from './themes.service.js';
import { Word } from './word.entity.js';

/** The dictionary: themes and the words of each game language, and their admin routes. */
@Module({
  imports: [TypeOrmModule.forFeature([Theme, ThemeTranslation, Word])],
  controllers: [AdminThemesController],
  providers: [ThemesRepository, ThemesService],
})
export class WordsModule {}
