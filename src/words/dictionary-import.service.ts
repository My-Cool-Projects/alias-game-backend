import { Injectable } from '@nestjs/common';

import { DataSource, EntityManager } from 'typeorm';

import { LOCALES, type Locale } from '../common/index.js';
import type { Theme } from './theme.entity.js';
import { WordsRepository } from './words.repository.js';
import type {
  Dictionary,
  DictionaryImportOptions,
  DictionaryImportResult,
  DictionaryTheme,
  DictionaryWord,
  LanguageImportResult,
} from './words.types.js';

/** Rolls the transaction of a dry run back. */
class DryRun extends Error {
  constructor(readonly result: DictionaryImportResult) {
    super('Dry run');
  }
}

/**
 * Loads dictionary files (see readDictionary) into the database, in one
 * transaction: all of it or nothing. Run again with the same files, it
 * changes nothing.
 *
 * - Themes are matched by code: new ones are added, listed ones get their
 *   titles and become active. Themes the files do not list stay as they are.
 * - Words of each language with a file: new spellings are added. Words are
 *   never edited (rooms play the dictionary of their creation time); with
 *   `retireMissing`, live words the file no longer lists are retired.
 */
@Injectable()
export class DictionaryImportService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly words: WordsRepository,
  ) {}

  async import(
    dictionary: Dictionary,
    options: DictionaryImportOptions,
  ): Promise<DictionaryImportResult> {
    try {
      return await this.dataSource.transaction(async (manager) => {
        await this.words.lockForImport(manager);
        const result = await this.apply(manager, dictionary, options.retireMissing);
        // Same queries, then a rollback: the counts are those of a real run.
        if (options.dryRun) throw new DryRun(result);
        return result;
      });
    } catch (error) {
      if (error instanceof DryRun) return error.result;
      throw error;
    }
  }

  private async apply(
    manager: EntityManager,
    dictionary: Dictionary,
    retireMissing: boolean,
  ): Promise<DictionaryImportResult> {
    const existing = new Map(
      (await this.words.findThemes(manager)).map((theme) => [theme.code, theme]),
    );
    const themeIds = new Map<string, number>();
    let themesAdded = 0;
    let themesUpdated = 0;

    for (const theme of dictionary.themes) {
      const found = existing.get(theme.code);
      if (!found) {
        const id = await this.words.insertTheme(manager, theme.code);
        await this.words.saveTitles(manager, id, theme.titles);
        themeIds.set(theme.code, id);
        themesAdded++;
        continue;
      }
      themeIds.set(theme.code, found.id);
      if (!found.isActive || !sameTitles(found, theme)) {
        await this.words.activateTheme(manager, found.id);
        await this.words.saveTitles(manager, found.id, theme.titles);
        themesUpdated++;
      }
    }

    const languages: LanguageImportResult[] = [];
    for (const language of LOCALES) {
      const words = dictionary.words[language];
      if (words) {
        languages.push(
          await this.importLanguage(manager, language, words, themeIds, retireMissing),
        );
      }
    }
    return { themesAdded, themesUpdated, languages };
  }

  private async importLanguage(
    manager: EntityManager,
    language: Locale,
    words: DictionaryWord[],
    themeIds: Map<string, number>,
    retireMissing: boolean,
  ): Promise<LanguageImportResult> {
    const key = (themeId: number, textNorm: string) => `${themeId}\n${textNorm}`;
    const live = new Map(
      (await this.words.findLiveWords(manager, language)).map((word) => [
        key(word.themeId, word.textNorm),
        word.id,
      ]),
    );

    const listed = new Set<string>();
    const toAdd = [];
    for (const word of words) {
      // readDictionary only lets through words of listed themes.
      const themeId = themeIds.get(word.theme)!;
      const wordKey = key(themeId, word.text.toLowerCase());
      listed.add(wordKey);
      if (!live.has(wordKey)) toAdd.push({ themeId, language, text: word.text });
    }
    const toRetire = retireMissing
      ? [...live].filter(([wordKey]) => !listed.has(wordKey)).map(([, id]) => id)
      : [];

    await this.words.insertWords(manager, toAdd);
    await this.words.retireWords(manager, toRetire, new Date());
    return {
      language,
      added: toAdd.length,
      retired: toRetire.length,
      unchanged: words.length - toAdd.length,
    };
  }
}

function sameTitles(theme: Theme, wanted: DictionaryTheme): boolean {
  const titles = theme.translations ?? [];
  return LOCALES.every(
    (locale) => titles.find((title) => title.locale === locale)?.title === wanted.titles[locale],
  );
}
