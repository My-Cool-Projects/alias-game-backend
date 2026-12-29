import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { getDataSourceToken } from '@nestjs/typeorm';

import { DataSource, QueryFailedError } from 'typeorm';

import { AppModule } from './../src/app.module.js';
import { Theme } from './../src/words/theme.entity.js';
import { Word } from './../src/words/word.entity.js';
import { cleanUp } from './support/database.js';

// The rules the dictionary tables keep themselves, on the schema the
// migrations produce. PostgreSQL and Redis come from Testcontainers.
describe('Dictionary schema (e2e)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let themeId: number;

  const addWord = async (text: string, language: Word['language'] = 'ru') =>
    await dataSource
      .getRepository(Word)
      .save({ themeId, language, text, textNorm: text.toLowerCase() });

  const violation = async (action: Promise<unknown>) => {
    const error = await action.then(
      () => undefined,
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(QueryFailedError);
    return (error as QueryFailedError & { driverError: { constraint?: string } }).driverError
      .constraint;
  };

  beforeAll(async () => {
    const moduleFixture = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleFixture.createNestApplication();
    await app.init();
    dataSource = app.get<DataSource>(getDataSourceToken());
  });

  beforeEach(async () => {
    await cleanUp(
      dataSource,
      'TRUNCATE "words", "theme_translations", "themes" RESTART IDENTITY CASCADE',
    );
    ({ id: themeId } = await dataSource.getRepository(Theme).save({ code: 'animals' }));
  });

  afterAll(async () => {
    await app.close();
  });

  it('keeps one live spelling per language and theme, regardless of case', async () => {
    await addWord('Ёж');

    expect(await violation(addWord('ЁЖ'))).toBe('wordsLiveTextUq');
    // Another language, or "е" for "ё": other words.
    await addWord('Ёж', 'uk');
    await addWord('Еж');
  });

  it('lets a retired word come back as a new row', async () => {
    const first = await addWord('ёж');
    await dataSource.getRepository(Word).update(first.id, { retiredAt: new Date() });

    const again = await addWord('ёж');

    expect(again.id).not.toBe(first.id);
  });

  it.each([
    ['surrounding spaces', ' ёж', 'wordsTextCheck'],
    ['two spaces in a phrase', 'морской  ёж', 'wordsTextCheck'],
  ])('refuses a word with %s', async (_, text, constraint) => {
    expect(await violation(addWord(text))).toBe(constraint);
  });

  it('refuses textNorm out of step with the text', async () => {
    const words = dataSource.getRepository(Word);

    expect(
      await violation(words.save({ themeId, language: 'ru', text: 'Ёж', textNorm: 'еж' })),
    ).toBe('wordsTextNormCheck');
  });

  it('refuses a theme code that is not lower-case Latin with hyphens', async () => {
    expect(await violation(dataSource.getRepository(Theme).save({ code: 'Sci Fi' }))).toBe(
      'themesCodeCheck',
    );
  });
});
