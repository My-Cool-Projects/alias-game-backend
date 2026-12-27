import { join } from 'node:path';

import type { INestApplicationContext } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { getDataSourceToken } from '@nestjs/typeorm';

import { DataSource } from 'typeorm';

import { CliModule } from './../src/cli/cli.module.js';
import { readDictionary } from './../src/words/dictionary-files.js';
import { DictionaryImportService } from './../src/words/dictionary-import.service.js';
import type { Dictionary, DictionaryTheme } from './../src/words/words.types.js';

const DATA_DIR = join(import.meta.dirname, '..', 'data', 'dictionary');

const titles = (title: string): DictionaryTheme['titles'] => ({ en: title, ru: title, uk: title });

// words:import on the schema the migrations produce. PostgreSQL comes from
// Testcontainers.
describe('Dictionary import (e2e)', () => {
  let cli: INestApplicationContext;
  let dataSource: DataSource;
  let importer: DictionaryImportService;

  const small = (words: string[]): Dictionary => ({
    themes: [{ code: 'animals', titles: titles('Animals') }],
    words: { en: words.map((text) => ({ theme: 'animals', text })) },
  });
  const run = async (
    dictionary: Dictionary,
    options: Partial<{ dryRun: boolean; retireMissing: boolean }> = {},
  ) => await importer.import(dictionary, { dryRun: false, retireMissing: false, ...options });

  const liveWords = async (language = 'en') =>
    (
      (await dataSource.query(
        'SELECT "text" FROM "words" WHERE "language" = $1 AND "retiredAt" IS NULL ORDER BY "text"',
        [language],
      )) as { text: string }[]
    ).map(({ text }) => text);

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [CliModule] }).compile();
    cli = await module.init();
    dataSource = cli.get<DataSource>(getDataSourceToken());
    importer = cli.get(DictionaryImportService);
  });

  beforeEach(async () => {
    await dataSource.query('TRUNCATE "words", "theme_translations", "themes" RESTART IDENTITY');
  });

  afterAll(async () => {
    await cli.close();
  });

  it('loads the starter dictionary once; a second run changes nothing', async () => {
    const dictionary = await readDictionary(DATA_DIR);
    const counts = Object.fromEntries(
      Object.entries(dictionary.words).map(([language, words]) => [language, words.length]),
    );

    const first = await run(dictionary);

    expect(first.themesAdded).toBe(dictionary.themes.length);
    expect(first.languages).toEqual(
      ['en', 'ru', 'uk'].map((language) => ({
        language,
        added: counts[language],
        retired: 0,
        unchanged: 0,
      })),
    );
    expect(await liveWords('ru')).toHaveLength(counts.ru);

    const second = await run(dictionary);

    expect(second).toEqual({
      themesAdded: 0,
      themesUpdated: 0,
      languages: ['en', 'ru', 'uk'].map((language) => ({
        language,
        added: 0,
        retired: 0,
        unchanged: counts[language],
      })),
    });
  });

  it('writes nothing on a dry run, and reports what a real run would do', async () => {
    const result = await run(small(['cat', 'dog']), { dryRun: true });

    expect(result).toEqual({
      themesAdded: 1,
      themesUpdated: 0,
      languages: [{ language: 'en', added: 2, retired: 0, unchanged: 0 }],
    });
    expect(await dataSource.query('SELECT 1 FROM "themes"')).toEqual([]);
  });

  it('matches words regardless of case, and keeps the first spelling', async () => {
    await run(small(['Cat']));

    const result = await run(small(['cat', 'dog']));

    expect(result.languages[0]).toMatchObject({ added: 1, unchanged: 1 });
    expect(await liveWords()).toEqual(['Cat', 'dog']);
  });

  it('keeps words the files no longer list, unless asked to retire them', async () => {
    await run(small(['cat', 'dog']));

    await run(small(['cat']));
    expect(await liveWords()).toEqual(['cat', 'dog']);

    const result = await run(small(['cat']), { retireMissing: true });
    expect(result.languages[0]).toMatchObject({ added: 0, retired: 1, unchanged: 1 });
    expect(await liveWords()).toEqual(['cat']);

    // Listed again, a retired word comes back as a new row.
    await run(small(['cat', 'dog']));
    const rows = (await dataSource.query(
      `SELECT "retiredAt" IS NULL AS live FROM "words" WHERE "text" = 'dog' ORDER BY "id"`,
    )) as { live: boolean }[];
    expect(rows).toEqual([{ live: false }, { live: true }]);
  });

  it('leaves languages without a file alone', async () => {
    await run({
      themes: [{ code: 'animals', titles: titles('Animals') }],
      words: { ru: [{ theme: 'animals', text: 'ёж' }] },
    });

    const result = await run(small(['cat']), { retireMissing: true });

    expect(result.languages.map(({ language }) => language)).toEqual(['en']);
    expect(await liveWords('ru')).toEqual(['ёж']);
  });

  it('updates the titles of a theme', async () => {
    await run(small(['cat']));

    const dictionary = small(['cat']);
    dictionary.themes[0].titles = { en: 'Animals', ru: 'Животные', uk: 'Тварини' };
    const result = await run(dictionary);

    expect(result).toMatchObject({ themesAdded: 0, themesUpdated: 1 });
    expect(
      await dataSource.query(
        'SELECT "locale", "title" FROM "theme_translations" ORDER BY "locale"',
      ),
    ).toEqual([
      { locale: 'en', title: 'Animals' },
      { locale: 'ru', title: 'Животные' },
      { locale: 'uk', title: 'Тварини' },
    ]);
    expect((await run(dictionary)).themesUpdated).toBe(0);
  });

  it('makes a listed theme active again', async () => {
    await run(small(['cat']));
    await dataSource.query('UPDATE "themes" SET "isActive" = false');

    const result = await run(small(['cat']));

    expect(result).toMatchObject({ themesAdded: 0, themesUpdated: 1 });
    expect(await dataSource.query('SELECT "isActive" FROM "themes"')).toEqual([{ isActive: true }]);
  });

  it('runs concurrent imports one after the other', async () => {
    await run(small([]));
    // Enough words that the transactions overlap: without the lock, the later
    // ones would insert the same words and hit the unique index.
    const words = Array.from({ length: 2000 }, (_, index) => `word${index}`);

    const results = await Promise.all(Array.from({ length: 4 }, () => run(small(words))));

    expect(results.map(({ languages }) => languages[0].added).toSorted((a, b) => a - b)).toEqual([
      0, 0, 0, 2000,
    ]);
    expect(await liveWords()).toHaveLength(2000);
  });
});
