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

// GET /themes for creating a room. PostgreSQL and Redis come from Testcontainers.
describe('Themes (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let token: string;
  const hasher = new PasswordHasher({ logN: 10 });

  const themes = (query: Record<string, string> = {}) =>
    request(app.getHttpServer())
      .get('/api/v1/themes')
      .query(query)
      .set('Authorization', `Bearer ${token}`);

  const insertTheme = async (code: string, isActive = true) => {
    const [{ id }] = (await dataSource.query(
      'INSERT INTO "themes" ("code", "isActive") VALUES ($1, $2) RETURNING "id"',
      [code, isActive],
    )) as [{ id: number }];
    await dataSource.query(
      `INSERT INTO "theme_translations" ("themeId", "locale", "title")
       VALUES ($1, 'en', $2), ($1, 'ru', $2), ($1, 'uk', $2)`,
      [id, code],
    );
    return id;
  };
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
       VALUES ('player@example.com', 'Player_1', 'player_1', 'player', now(), $1, now())`,
      [await hasher.hash(PASSWORD)],
    );
    const { body } = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email: 'player@example.com', password: PASSWORD })
      .expect(200);
    token = (body as { accessToken: string }).accessToken;

    await cleanUp(
      dataSource,
      'TRUNCATE "words", "theme_translations", "themes" RESTART IDENTITY CASCADE',
    );
    const animals = await insertTheme('animals');
    await addWord(animals, 'en', 'cat');
    await addWord(animals, 'en', 'dog');
    await addWord(animals, 'ru', 'кот');
    const food = await insertTheme('food');
    await addWord(food, 'ru', 'суп');
    await addWord(food, 'en', 'pie', true);
    const sport = await insertTheme('sport', false);
    await addWord(sport, 'en', 'golf');
    await insertTheme('empty');
  });

  afterAll(async () => {
    await app.close();
  });

  it('lists active themes with live words, by code', async () => {
    const { body } = await themes().expect(200);

    expect(body).toEqual([
      {
        id: 1,
        code: 'animals',
        titles: { en: 'animals', ru: 'animals', uk: 'animals' },
        words: { en: 2, ru: 1, uk: 0 },
      },
      expect.objectContaining({ code: 'food', words: { en: 0, ru: 1, uk: 0 } }),
    ]);
  });

  it('lists only themes with words in the game language', async () => {
    const codes = async (language: string) =>
      ((await themes({ language }).expect(200)).body as { code: string }[]).map(({ code }) => code);

    expect(await codes('en')).toEqual(['animals']);
    expect(await codes('ru')).toEqual(['animals', 'food']);
    expect(await codes('uk')).toEqual([]);
  });

  it('answers 400 INVALID_LOCALE for an unknown language', async () => {
    const { body } = await themes({ language: 'de' }).expect(400);

    expect(body).toMatchObject({ details: [{ field: 'language', code: 'INVALID_LOCALE' }] });
  });
});
