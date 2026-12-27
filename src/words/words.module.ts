import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { AdminThemesController } from './admin-themes.controller.js';
import { AdminWordsController } from './admin-words.controller.js';
import { GamePoolService } from './game-pool.service.js';
import { ThemeTranslation } from './theme-translation.entity.js';
import { Theme } from './theme.entity.js';
import { ThemesController } from './themes.controller.js';
import { ThemesRepository } from './themes.repository.js';
import { ThemesService } from './themes.service.js';
import { Word } from './word.entity.js';
import { WordsRepository } from './words.repository.js';
import { WordsService } from './words.service.js';

/**
 * The dictionary: themes and the words of each game language, their admin
 * routes, the themes for new rooms, and the word pool of a game.
 */
@Module({
  imports: [TypeOrmModule.forFeature([Theme, ThemeTranslation, Word])],
  controllers: [ThemesController, AdminThemesController, AdminWordsController],
  providers: [ThemesRepository, ThemesService, WordsRepository, WordsService, GamePoolService],
  exports: [GamePoolService],
})
export class WordsModule {}
