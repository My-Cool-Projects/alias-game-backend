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
const TITLES = { en: 'Animals', ru: 'Животные', uk: 'Тварини' };

// The admin routes of themes. Who may call them is checked by the access
// matrix test. PostgreSQL and Redis come from Testcontainers.
describe('Admin themes (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let token: string;
  const hasher = new PasswordHasher({ logN: 10 });

  const api = () => request(app.getHttpServer());
  const auth = (call: request.Test) => call.set('Authorization', `Bearer ${token}`);
  const create = (body: object) => auth(api().post('/api/v1/admin/themes')).send(body);
  const patch = (id: number | string, body: object) =>
    auth(api().patch(`/api/v1/admin/themes/${id}`)).send(body);
  const remove = (id: number | string) => auth(api().delete(`/api/v1/admin/themes/${id}`));
  const list = async () =>
    (await auth(api().get('/api/v1/admin/themes')).expect(200)).body as { code: string }[];

  const createAnimals = async () =>
    (await create({ code: 'animals', titles: TITLES }).expect(201)).body as { id: number };

  const addWord = async (themeId: number, language: string, text: string, retired = false) => {
    await dataSource.query(
      `INSERT INTO "words" ("themeId", "language", "text", "textNorm", "retiredAt")
       VALUES ($1, $2, $3::varchar, lower($3::varchar), ${retired ? 'now()' : 'NULL'})`,
      [themeId, language, text],
    );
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
  });

  afterAll(async () => {
    await app.close();
  });

  describe('POST /admin/themes', () => {
    it('creates an active theme with its titles, trimmed', async () => {
      const { body } = await create({
        code: ' animals ',
        titles: { ...TITLES, en: ' Animals ' },
      }).expect(201);

      expect(body).toEqual({
        id: 1,
        code: 'animals',
        isActive: true,
        titles: TITLES,
        liveWords: { en: 0, ru: 0, uk: 0 },
      });
    });

    it('creates a theme turned off', async () => {
      const { body } = await create({ code: 'food', titles: TITLES, isActive: false }).expect(201);

      expect(body).toMatchObject({ isActive: false });
    });

    it('answers 409 THEME_CODE_TAKEN for a taken code, also to concurrent requests', async () => {
      const answers = await Promise.all([
        create({ code: 'animals', titles: TITLES }),
        create({ code: 'animals', titles: TITLES }),
      ]);

      expect(answers.map(({ status }) => status).toSorted((a, b) => a - b)).toEqual([201, 409]);
      expect(answers.find(({ status }) => status === 409)?.body).toMatchObject({
        code: 'THEME_CODE_TAKEN',
      });
      expect(await list()).toHaveLength(1);
    });

    it.each([
      ['a code with upper case and spaces', { code: 'Sci Fi' }, 'code', 'INVALID_THEME_CODE'],
      ['a code over 40 characters', { code: 'a'.repeat(41) }, 'code', 'MAX_STRING_LENGTH_40'],
      ['no titles', { titles: undefined }, 'titles', 'MUST_BE_OBJECT'],
      ['a blank title', { titles: { ...TITLES, ru: '  ' } }, 'titles.ru', 'MUST_NOT_BE_EMPTY'],
      ['a missing title', { titles: { en: 'A', ru: 'Б' } }, 'titles.uk', 'MUST_BE_STRING'],
      [
        'a title over 80 characters',
        { titles: { ...TITLES, en: 'a'.repeat(81) } },
        'titles.en',
        'MAX_STRING_LENGTH_80',
      ],
      ['an unknown field', { id: 5 }, 'id', 'PROPERTY_NOT_ALLOWED'],
    ])('answers 400 for %s', async (_, change, field, code) => {
      const { body } = await create({ code: 'animals', titles: TITLES, ...change }).expect(400);

      expect(body).toMatchObject({ code: 'VALIDATION_FAILED' });
      expect((body as { details: unknown[] }).details).toContainEqual({ field, code });
    });
  });

  describe('GET /admin/themes', () => {
    it('lists the themes by code, with live words per language', async () => {
      await create({ code: 'sport', titles: TITLES, isActive: false }).expect(201);
      const { id } = await createAnimals();
      await addWord(id, 'en', 'cat');
      await addWord(id, 'en', 'dog');
      await addWord(id, 'ru', 'ёж');
      await addWord(id, 'en', 'emu', true);

      const themes = await list();

      expect(themes).toEqual([
        expect.objectContaining({ code: 'animals', liveWords: { en: 2, ru: 1, uk: 0 } }),
        expect.objectContaining({ code: 'sport', isActive: false }),
      ]);
    });
  });

  describe('PATCH /admin/themes/{id}', () => {
    it('changes the code, some titles and isActive', async () => {
      const { id } = await createAnimals();

      const { body } = await patch(id, {
        code: 'wild-animals',
        isActive: false,
        titles: { uk: 'Дикі тварини' },
      }).expect(200);

      expect(body).toEqual({
        id,
        code: 'wild-animals',
        isActive: false,
        titles: { ...TITLES, uk: 'Дикі тварини' },
        liveWords: { en: 0, ru: 0, uk: 0 },
      });
    });

    it('changes the titles alone', async () => {
      const { id } = await createAnimals();

      const { body } = await patch(id, { titles: { en: 'Beasts' } }).expect(200);

      expect(body).toMatchObject({ code: 'animals', titles: { ...TITLES, en: 'Beasts' } });
    });

    it('answers 400 NOTHING_TO_UPDATE for a body without changes', async () => {
      const { id } = await createAnimals();

      for (const empty of [{}, { titles: {} }]) {
        const { body } = await patch(id, empty).expect(400);

        expect(body).toMatchObject({ details: [{ field: '', code: 'NOTHING_TO_UPDATE' }] });
      }
    });

    it('answers 400 for null fields', async () => {
      const { id } = await createAnimals();

      const { body } = await patch(id, { code: null, isActive: null }).expect(400);

      expect((body as { details: unknown[] }).details).toEqual(
        expect.arrayContaining([
          { field: 'code', code: 'MUST_BE_STRING' },
          { field: 'isActive', code: 'MUST_BE_BOOLEAN' },
        ]),
      );
    });

    it.each([{ isActive: false }, { titles: { en: 'Beasts' } }])(
      'answers 404 THEME_NOT_FOUND for an unknown theme: %j',
      async (changes) => {
        const { body } = await patch(7, changes).expect(404);

        expect(body).toMatchObject({ code: 'THEME_NOT_FOUND' });
      },
    );

    it('answers 409 THEME_CODE_TAKEN for the code of another theme', async () => {
      await createAnimals();
      const { body: food } = await create({ code: 'food', titles: TITLES }).expect(201);

      const { body } = await patch((food as { id: number }).id, { code: 'animals' }).expect(409);

      expect(body).toMatchObject({ code: 'THEME_CODE_TAKEN' });
    });

    it.each([
      ['abc', 'MUST_BE_INTEGER'],
      ['1.5', 'MUST_BE_INTEGER'],
      ['0', 'OUT_OF_RANGE'],
      ['32768', 'OUT_OF_RANGE'],
    ])('answers 400 for the id %j', async (id, code) => {
      const { body } = await patch(id, { isActive: false }).expect(400);

      expect(body).toMatchObject({ details: [{ field: 'id', code }] });
    });
  });

  describe('DELETE /admin/themes/{id}', () => {
    it('deletes a theme without words, with its titles', async () => {
      const { id } = await createAnimals();

      await remove(id).expect(204);

      expect(await list()).toEqual([]);
      expect(await dataSource.query('SELECT 1 FROM "theme_translations"')).toEqual([]);
    });

    it('answers 409 THEME_HAS_WORDS for a theme with words, even retired ones', async () => {
      const { id } = await createAnimals();
      await addWord(id, 'en', 'emu', true);

      const { body } = await remove(id).expect(409);

      expect(body).toMatchObject({ code: 'THEME_HAS_WORDS' });
      expect(await list()).toHaveLength(1);
    });

    it('answers 404 THEME_NOT_FOUND for an unknown theme', async () => {
      const { body } = await remove(7).expect(404);

      expect(body).toMatchObject({ code: 'THEME_NOT_FOUND' });
    });
  });
});
