import { Injectable } from '@nestjs/common';

import { EntityManager, In, IsNull } from 'typeorm';

import { LOCALES, type Locale } from '../common/index.js';
import { ThemeTranslation } from './theme-translation.entity.js';
import { Theme } from './theme.entity.js';
import { Word } from './word.entity.js';
import type { LiveWord, NewWord } from './words.types.js';

/** Rows per INSERT: well under PostgreSQL's 65535 parameters. */
const INSERT_CHUNK = 1000;

/**
 * Queries on themes, their titles and words. Methods take the caller's
 * EntityManager: the dictionary import runs them in one transaction.
 */
@Injectable()
export class WordsRepository {
  /** Lets one dictionary import run at a time, until the transaction ends. */
  async lockForImport(manager: EntityManager): Promise<void> {
    await manager.query(`SELECT pg_advisory_xact_lock(hashtext('words:import'))`);
  }

  async findThemes(manager: EntityManager): Promise<Theme[]> {
    return await manager.getRepository(Theme).find({ relations: { translations: true } });
  }

  async insertTheme(manager: EntityManager, code: string): Promise<number> {
    const { id } = await manager.getRepository(Theme).save({ code });
    return id;
  }

  async activateTheme(manager: EntityManager, id: number): Promise<void> {
    await manager.getRepository(Theme).update({ id }, { isActive: true });
  }

  /** Inserts the titles, or replaces them where the theme has one in that language. */
  async saveTitles(
    manager: EntityManager,
    themeId: number,
    titles: Record<Locale, string>,
  ): Promise<void> {
    await manager
      .createQueryBuilder()
      .insert()
      .into(ThemeTranslation)
      .values(LOCALES.map((locale) => ({ themeId, locale, title: titles[locale] })))
      .orUpdate(['title'], ['themeId', 'locale'])
      .execute();
  }

  async findLiveWords(manager: EntityManager, language: Locale): Promise<LiveWord[]> {
    return await manager.getRepository(Word).find({
      select: { id: true, themeId: true, textNorm: true },
      where: { language, retiredAt: IsNull() },
    });
  }

  async insertWords(manager: EntityManager, words: NewWord[]): Promise<void> {
    for (let start = 0; start < words.length; start += INSERT_CHUNK) {
      await manager
        .createQueryBuilder()
        .insert()
        .into(Word)
        .values(
          words
            .slice(start, start + INSERT_CHUNK)
            .map((word) => ({ ...word, textNorm: word.text.toLowerCase() })),
        )
        .execute();
    }
  }

  async retireWords(manager: EntityManager, ids: number[], retiredAt: Date): Promise<void> {
    if (ids.length === 0) return;
    await manager.getRepository(Word).update({ id: In(ids) }, { retiredAt });
  }
}
