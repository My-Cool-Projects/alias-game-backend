import { PasswordHasher } from '@nestjs/authentication';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { getDataSourceToken } from '@nestjs/typeorm';

import request from 'supertest';
import { App } from 'supertest/types.js';
import { DataSource } from 'typeorm';

import { AppModule } from './../src/app.module.js';
import { configureApp } from './../src/app.setup.js';
import { cleanUp } from './support/database.js';

const PASSWORD = 'correct horse battery';

interface WordBody {
  id: number;
  themeId: number;
  language: string;
  text: string;
  addedAt: string;
  retiredAt: string | null;
}

// The admin routes of words. Who may call them is checked by the access
// matrix test. PostgreSQL and Redis come from Testcontainers.
describe('Admin words (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let token: string;
  let animals: number;
  let food: number;
  const hasher = new PasswordHasher({ logN: 10 });

  const api = () => request(app.getHttpServer());
  const auth = (call: request.Test) => call.set('Authorization', `Bearer ${token}`);
  const add = (body: object) => auth(api().post('/api/v1/admin/words')).send(body);
  const addEn = async (...texts: string[]) =>
    (await add({ themeId: animals, language: 'en', texts }).expect(201)).body as {
      added: WordBody[];
      skipped: string[];
    };
  const patch = (id: number | string, body: object) =>
    auth(api().patch(`/api/v1/admin/words/${id}`)).send(body);
  const retire = (id: number | string) => auth(api().delete(`/api/v1/admin/words/${id}`));
  const list = (query: Record<string, string | number> = {}) =>
    auth(api().get('/api/v1/admin/words')).query(query);
  const texts = async (query: Record<string, string | number> = {}) =>
    ((await list(query).expect(200)).body as { items: WordBody[] }).items.map(({ text }) => text);

  const insertTheme = async (code: string) => {
    const [{ id }] = (await dataSource.query(
      'INSERT INTO "themes" ("code") VALUES ($1) RETURNING "id"',
      [code],
    )) as [{ id: number }];
    return id;
  };

  beforeAll(async () => {
    const moduleFixture = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PasswordHasher)
      .useValue(hasher)
      .compile();
    app = moduleFixture.createNestApplication();
    configureApp(app);
    await app.init();
    dataSource = app.get<DataSource>(getDataSourceToken());

    await cleanUp(dataSource, 'TRUNCATE "users" CASCADE');
    await dataSource.query(
      `INSERT INTO "users" ("email", "nickname", "nicknameNorm", "role", "dataConsentAt",
         "passwordHash", "activatedAt")
       VALUES ('admin@example.com', 'Admin_1', 'admin_1', 'admin', now(), $1, now())`,
      [await hasher.hash(PASSWORD)],
    );
    const { body } = await api()
      .post('/api/v1/auth/login')
      .send({ email: 'admin@example.com', password: PASSWORD })
      .expect(200);
    token = (body as { accessToken: string }).accessToken;
  });

  beforeEach(async () => {
    await cleanUp(
      dataSource,
      'TRUNCATE "words", "theme_translations", "themes" RESTART IDENTITY CASCADE',
    );
    animals = await insertTheme('animals');
    food = await insertTheme('food');
  });

  afterAll(async () => {
    await app.close();
  });

  describe('POST /admin/words', () => {
    it('adds normalized words in the order sent', async () => {
      const { body } = await add({
        themeId: animals,
        language: 'uk',
        texts: ['  морський   їжак ', 'хом\u2019як'],
      }).expect(201);

      expect(body).toEqual({
        added: [
          {
            id: 1,
            themeId: animals,
            language: 'uk',
            text: 'морський їжак',
            addedAt: expect.any(String),
            retiredAt: null,
          },
          expect.objectContaining({ id: 2, text: "хом'як" }),
        ],
        skipped: [],
      });
    });

    it('skips words the theme has live, regardless of case, and repeats in the request', async () => {
      await addEn('Cat');

      const result = await addEn('dog', 'CAT', 'Dog', 'emu');

      expect(result.added.map(({ text }) => text)).toEqual(['dog', 'emu']);
      expect(result.skipped).toEqual(['CAT', 'Dog']);
      expect(await texts()).toEqual(['Cat', 'dog', 'emu']);
    });

    it('adds the same word to another theme or language', async () => {
      await addEn('orange');

      await add({ themeId: food, language: 'en', texts: ['orange'] }).expect(201);
      const { body } = await add({ themeId: animals, language: 'ru', texts: ['ёж', 'еж'] });

      expect((body as { skipped: string[] }).skipped).toEqual([]);
      expect(await texts({ status: 'all' })).toHaveLength(4);
    });

    it('adds a retired word again as a new row', async () => {
      const [cat] = (await addEn('cat')).added;
      await retire(cat!.id).expect(204);

      const { added } = await addEn('cat');

      expect(added[0]!.id).not.toBe(cat!.id);
    });

    it('adds concurrent requests with the same words once', async () => {
      // English letters only: the index in base 26, a-z for its digits.
      const words = Array.from({ length: 300 }, (_, index) =>
        index
          .toString(26)
          .replaceAll(/./g, (digit) => String.fromCharCode(97 + parseInt(digit, 26))),
      ).map((letters) => `word ${letters}`);

      const results = await Promise.all(
        Array.from({ length: 3 }, () => add({ themeId: animals, language: 'en', texts: words })),
      );

      expect(results.map(({ status }) => status)).toEqual([201, 201, 201]);
      const added = results.map(({ body }) => (body as { added: unknown[] }).added.length);
      expect(added.reduce((sum, count) => sum + count, 0)).toBe(300);
      expect(await texts({ limit: 200 })).toHaveLength(200);
    });

    it('checks every word first and adds none when one is bad', async () => {
      const { body } = await add({
        themeId: animals,
        language: 'ru',
        texts: ['кошка', 'їжак', '  ', 'а'.repeat(65), 'cat'],
      }).expect(400);

      expect(body).toMatchObject({
        code: 'VALIDATION_FAILED',
        details: [
          { field: 'texts.1', code: 'INVALID_WORD_CHARACTERS' },
          { field: 'texts.2', code: 'MUST_NOT_BE_EMPTY' },
          { field: 'texts.3', code: 'MAX_STRING_LENGTH_64' },
          { field: 'texts.4', code: 'INVALID_WORD_CHARACTERS' },
        ],
      });
      expect(await texts()).toEqual([]);
    });

    it.each([
      ['no words', { texts: [] }, 'texts', 'ARRAY_MIN_SIZE_1'],
      [
        '501 words',
        { texts: Array.from({ length: 501 }, () => 'cat') },
        'texts',
        'ARRAY_MAX_SIZE_500',
      ],
      ['a word that is not a string', { texts: ['cat', 5] }, 'texts', 'MUST_BE_STRING'],
      ['no list', { texts: 'cat' }, 'texts', 'MUST_BE_ARRAY'],
      ['an unknown language', { language: 'de' }, 'language', 'INVALID_LOCALE'],
      ['a theme id out of range', { themeId: 0 }, 'themeId', 'OUT_OF_RANGE'],
    ])('answers 400 for %s', async (_, change, field, code) => {
      const { body } = await add({
        themeId: animals,
        language: 'en',
        texts: ['cat'],
        ...change,
      }).expect(400);

      expect((body as { details: unknown[] }).details).toContainEqual({ field, code });
    });

    it('answers 404 THEME_NOT_FOUND for an unknown theme', async () => {
      const { body } = await add({ themeId: 99, language: 'en', texts: ['cat'] }).expect(404);

      expect(body).toMatchObject({ code: 'THEME_NOT_FOUND' });
    });
  });

  describe('GET /admin/words', () => {
    it('filters by language, theme, part of the word and status', async () => {
      await addEn('cat', 'catfish', 'dog');
      await add({ themeId: food, language: 'en', texts: ['cattle feed'] }).expect(201);
      await add({ themeId: animals, language: 'ru', texts: ['кот'] }).expect(201);
      const [, , dog] = ((await list().expect(200)).body as { items: WordBody[] }).items;
      await retire(dog!.id).expect(204);

      expect(await texts()).toEqual(['cat', 'catfish', 'cattle feed', 'кот']);
      expect(await texts({ language: 'ru' })).toEqual(['кот']);
      expect(await texts({ themeId: food })).toEqual(['cattle feed']);
      expect(await texts({ search: ' CAT', themeId: animals })).toEqual(['cat', 'catfish']);
      expect(await texts({ status: 'retired' })).toEqual(['dog']);
      expect(await texts({ status: 'all', language: 'en', themeId: animals })).toEqual([
        'cat',
        'catfish',
        'dog',
      ]);
    });

    it('matches % and _ in a search as typed', async () => {
      await addEn('push-up');

      expect(await texts({ search: '%' })).toEqual([]);
      expect(await texts({ search: 'h_u' })).toEqual([]);
      expect(await texts({ search: 'h-u' })).toEqual(['push-up']);
    });

    it('pages by id', async () => {
      await addEn('ant', 'bee', 'cat', 'dog', 'emu');

      const first = (await list({ limit: 2 }).expect(200)).body as {
        items: WordBody[];
        nextCursor: number | null;
      };
      const second = (await list({ limit: 2, after: first.nextCursor! }).expect(200)).body as {
        items: WordBody[];
        nextCursor: number | null;
      };
      const last = (await list({ limit: 2, after: second.nextCursor! }).expect(200)).body as {
        items: WordBody[];
        nextCursor: number | null;
      };

      expect(first.items.map(({ text }) => text)).toEqual(['ant', 'bee']);
      expect(second.items.map(({ text }) => text)).toEqual(['cat', 'dog']);
      expect(last).toEqual({ items: [expect.objectContaining({ text: 'emu' })], nextCursor: null });
      // A last page that is full has no next one either.
      expect((await list({ limit: 5 }).expect(200)).body).toMatchObject({ nextCursor: null });
    });

    it.each([
      [{ language: 'de' }, 'language', 'INVALID_LOCALE'],
      [{ status: 'gone' }, 'status', 'INVALID_WORD_STATUS'],
      [{ limit: 201 }, 'limit', 'OUT_OF_RANGE'],
      [{ limit: 'ten' }, 'limit', 'MUST_BE_INTEGER'],
      [{ themeId: 40000 }, 'themeId', 'OUT_OF_RANGE'],
      [{ search: 'a'.repeat(65) }, 'search', 'MAX_STRING_LENGTH_64'],
      [{ page: 2 }, 'page', 'PROPERTY_NOT_ALLOWED'],
    ])('answers 400 for %j', async (query, field, code) => {
      const { body } = await list(query).expect(400);

      expect(body).toMatchObject({ details: [{ field, code }] });
    });
  });

  describe('PATCH /admin/words/{id}', () => {
    it('retires the word and adds the new spelling', async () => {
      const [cat] = (await addEn('cat')).added;

      const { body } = await patch(cat!.id, { text: ' wild   cat ' }).expect(200);

      expect(body).toMatchObject({ themeId: animals, language: 'en', text: 'wild cat' });
      expect((body as WordBody).id).not.toBe(cat!.id);
      expect(await texts({ status: 'retired' })).toEqual(['cat']);
      expect(await texts()).toEqual(['wild cat']);
    });

    it('retires the word on the database clock, when the new one is added', async () => {
      const [cat] = (await addEn('cat')).added;

      const { body } = await patch(cat!.id, { text: 'wild cat' }).expect(200);

      const [old] = ((await list({ status: 'retired' }).expect(200)).body as { items: WordBody[] })
        .items;
      expect(old!.retiredAt).toBe((body as WordBody).addedAt);
    });

    it('changes the case alone, or moves the word to another theme', async () => {
      const [cat] = (await addEn('cat')).added;

      const { body: renamed } = await patch(cat!.id, { text: 'Cat' }).expect(200);
      const { body: moved } = await patch((renamed as WordBody).id, { themeId: food }).expect(200);

      expect(moved).toMatchObject({ themeId: food, text: 'Cat' });
      expect(await texts({ status: 'all' })).toEqual(['cat', 'Cat', 'Cat']);
    });

    it('changes nothing for the same values', async () => {
      const [cat] = (await addEn('cat')).added;

      const { body } = await patch(cat!.id, { text: ' cat ', themeId: animals }).expect(200);

      expect(body).toEqual(cat);
      expect(await texts({ status: 'all' })).toEqual(['cat']);
    });

    it('answers 409 WORD_EXISTS when the theme has the new spelling, and changes nothing', async () => {
      const [cat] = (await addEn('cat', 'dog')).added;

      const { body } = await patch(cat!.id, { text: 'DOG' }).expect(409);

      expect(body).toMatchObject({ code: 'WORD_EXISTS' });
      expect(await texts()).toEqual(['cat', 'dog']);
    });

    it('answers 409 WORD_RETIRED for a retired word, also to the second of two changes', async () => {
      const [cat] = (await addEn('cat')).added;

      const answers = await Promise.all([
        patch(cat!.id, { text: 'kitten' }),
        patch(cat!.id, { text: 'kitty' }),
      ]);

      expect(answers.map(({ status }) => status).toSorted((a, b) => a - b)).toEqual([200, 409]);
      expect(answers.find(({ status }) => status === 409)?.body).toMatchObject({
        code: 'WORD_RETIRED',
      });
      expect(await texts()).toHaveLength(1);
    });

    it('answers 404 THEME_NOT_FOUND for an unknown theme, and changes nothing', async () => {
      const [cat] = (await addEn('cat')).added;

      const { body } = await patch(cat!.id, { themeId: 99 }).expect(404);

      expect(body).toMatchObject({ code: 'THEME_NOT_FOUND' });
      expect(await texts()).toEqual(['cat']);
    });

    it('answers 404 WORD_NOT_FOUND for an unknown word', async () => {
      const { body } = await patch(99, { text: 'cat' }).expect(404);

      expect(body).toMatchObject({ code: 'WORD_NOT_FOUND' });
    });

    it.each([
      [{}, '', 'NOTHING_TO_UPDATE'],
      [{ text: 'кот' }, 'text', 'INVALID_WORD_CHARACTERS'],
      [{ text: ' ' }, 'text', 'MUST_NOT_BE_EMPTY'],
      [{ text: null }, 'text', 'MUST_BE_STRING'],
      [{ language: 'ru' }, 'language', 'PROPERTY_NOT_ALLOWED'],
    ])('answers 400 for %j', async (change, field, code) => {
      const [cat] = (await addEn('cat')).added;

      const { body } = await patch(cat!.id, change).expect(400);

      expect(body).toMatchObject({ details: [{ field, code }] });
    });
  });

  describe('DELETE /admin/words/{id}', () => {
    it('retires the word, once', async () => {
      const [cat] = (await addEn('cat')).added;

      await retire(cat!.id).expect(204);
      const [retired] = (
        (await list({ status: 'retired' }).expect(200)).body as {
          items: WordBody[];
        }
      ).items;
      await retire(cat!.id).expect(204);

      expect(await texts()).toEqual([]);
      expect(
        ((await list({ status: 'retired' }).expect(200)).body as { items: WordBody[] }).items,
      ).toEqual([retired]);
    });

    it('answers 404 WORD_NOT_FOUND for an unknown word', async () => {
      const { body } = await retire(99).expect(404);

      expect(body).toMatchObject({ code: 'WORD_NOT_FOUND' });
    });

    it('answers 400 for an id out of range', async () => {
      const { body } = await retire('2147483648').expect(400);

      expect(body).toMatchObject({ details: [{ field: 'id', code: 'OUT_OF_RANGE' }] });
    });
  });
});
