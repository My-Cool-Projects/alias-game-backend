import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';

import { EntityManager, In, Repository } from 'typeorm';

import type { Locale } from '../common/index.js';
import { ThemeTranslation } from './theme-translation.entity.js';
import { Theme } from './theme.entity.js';
import { Word } from './word.entity.js';

/** How many live words one theme has in one game language. */
export interface LiveWordCount {
  themeId: number;
  language: Locale;
  count: number;
}

/**
 * Queries on themes and their titles. Methods that take an EntityManager run
 * in the caller's transaction.
 */
@Injectable()
export class ThemesRepository {
  constructor(
    @InjectRepository(Theme) private readonly themes: Repository<Theme>,
    @InjectRepository(Word) private readonly words: Repository<Word>,
  ) {}

  /** Every theme with its titles, by code. */
  async findAll(): Promise<Theme[]> {
    return await this.themes.find({ relations: { translations: true }, order: { code: 'ASC' } });
  }

  /** Themes offered for new rooms, with their titles, by code. */
  async findActive(): Promise<Theme[]> {
    return await this.themes.find({
      where: { isActive: true },
      relations: { translations: true },
      order: { code: 'ASC' },
    });
  }

  async findById(id: number): Promise<Theme | null> {
    return await this.themes.findOne({ where: { id }, relations: { translations: true } });
  }

  /** Whether the theme exists; locks its row until the transaction ends. */
  async lock(manager: EntityManager, id: number): Promise<boolean> {
    const theme = await manager
      .getRepository(Theme)
      .findOne({ select: { id: true }, where: { id }, lock: { mode: 'pessimistic_write' } });
    return theme !== null;
  }

  /** Live words per theme and language, of the given themes or of all. */
  async countLiveWords(themeIds?: number[]): Promise<LiveWordCount[]> {
    const query = this.words
      .createQueryBuilder('word')
      .select('word.themeId', 'themeId')
      .addSelect('word.language', 'language')
      .addSelect('count(*)::int', 'count')
      .where('word.retiredAt IS NULL')
      .groupBy('word.themeId')
      .addGroupBy('word.language');
    if (themeIds) query.andWhere({ themeId: In(themeIds) });
    return await query.getRawMany<LiveWordCount>();
  }

  /** Inserts the theme; a taken code fails with a unique violation. */
  async insert(
    manager: EntityManager,
    theme: { code: string; isActive: boolean },
  ): Promise<number> {
    const { id } = await manager.getRepository(Theme).save(theme);
    return id;
  }

  async update(
    manager: EntityManager,
    id: number,
    changes: { code?: string; isActive?: boolean },
  ): Promise<void> {
    await manager.getRepository(Theme).update({ id }, changes);
  }

  /** Inserts the titles given, or replaces them where the theme has one in that language. */
  async saveTitles(
    manager: EntityManager,
    themeId: number,
    titles: Partial<Record<Locale, string>>,
  ): Promise<void> {
    const rows = Object.entries(titles)
      .filter(([, title]) => title !== undefined)
      .map(([locale, title]) => ({ themeId, locale: locale as Locale, title }));
    if (rows.length === 0) return;
    await manager
      .createQueryBuilder()
      .insert()
      .into(ThemeTranslation)
      .values(rows)
      .orUpdate(['title'], ['themeId', 'locale'])
      .execute();
  }

  /**
   * Deletes the theme and its titles; false when there is no such theme. A
   * theme with words fails with a foreign key violation.
   */
  async delete(id: number): Promise<boolean> {
    const { affected } = await this.themes.delete({ id });
    return affected === 1;
  }
}
