import { PasswordHasher } from '@nestjs/authentication';
import { INestApplication, type INestApplicationContext } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { getDataSourceToken } from '@nestjs/typeorm';

import request from 'supertest';
import { App } from 'supertest/types.js';
import { DataSource } from 'typeorm';

import { AppModule } from './../src/app.module.js';
import { configureApp } from './../src/app.setup.js';
import { CliModule } from './../src/cli/cli.module.js';
import { CreateAdminError, CreateAdminService } from './../src/cli/create-admin.service.js';
import { cleanUp } from './support/database.js';

const PASSWORD = 'correct horse battery';

// PostgreSQL and Redis come from Testcontainers.
describe('admin:create (e2e)', () => {
  let cli: INestApplicationContext;
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let service: CreateAdminService;
  const hasher = new PasswordHasher({ logN: 10 });

  const valid = {
    email: ' Admin@Example.com ',
    nickname: 'Admin_1',
    password: PASSWORD,
    passwordConfirmation: PASSWORD,
  };

  const countUsers = async () =>
    Number((await dataSource.query('SELECT count(*) FROM "users"'))[0].count);

  beforeAll(async () => {
    const cliModule = await Test.createTestingModule({ imports: [CliModule] })
      .overrideProvider(PasswordHasher)
      .useValue(hasher)
      .compile();
    cli = await cliModule.init();
    service = cli.get(CreateAdminService);

    const appModule = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PasswordHasher)
      .useValue(hasher)
      .compile();
    app = appModule.createNestApplication();
    configureApp(app);
    await app.init();
    dataSource = app.get<DataSource>(getDataSourceToken());
  });

  beforeEach(async () => {
    await cleanUp(dataSource, 'TRUNCATE "users" CASCADE');
  });

  afterAll(async () => {
    await app.close();
    await cli.close();
  });

  it('creates an activated admin who signs in at once', async () => {
    const admin = await service.create(valid);

    expect(admin).toEqual({
      id: expect.any(String),
      email: 'admin@example.com',
      nickname: 'Admin_1',
    });
    const login = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email: 'admin@example.com', password: PASSWORD })
      .expect(200);
    const { body } = await request(app.getHttpServer())
      .get('/api/v1/me')
      .set('Authorization', `Bearer ${(login.body as { accessToken: string }).accessToken}`)
      .expect(200);
    expect(body).toMatchObject({ id: admin.id, role: 'admin', uiLocale: 'en' });
  });

  it('refuses invalid details with the failed rules, and creates nothing', async () => {
    const error = await service
      .create({ ...valid, email: 'not an email', nickname: 'x', passwordConfirmation: 'other' })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(CreateAdminError);
    expect((error as CreateAdminError).fields).toEqual(
      expect.arrayContaining([
        { field: 'email', code: 'INVALID_EMAIL' },
        { field: 'nickname', code: 'MIN_STRING_LENGTH_3' },
        { field: 'passwordConfirmation', code: 'PASSWORDS_DO_NOT_MATCH' },
      ]),
    );
    expect(await countUsers()).toBe(0);
  });

  it.each([
    ['email', { nickname: 'Other_1' }, 'An account with this email exists already'],
    ['nickname', { email: 'other@example.com' }, 'An account with this nickname exists already'],
  ])(
    'refuses a taken %s, also of an account not activated yet',
    async (_field, change, message) => {
      // Registered, not activated: no password yet.
      await dataSource.query(
        `INSERT INTO "users" ("email", "nickname", "nicknameNorm", "dataConsentAt")
       VALUES ('admin@example.com', 'admin_1', 'admin_1', now())`,
      );

      await expect(service.create({ ...valid, ...change })).rejects.toThrow(
        new CreateAdminError(message),
      );
      expect(await countUsers()).toBe(1);
    },
  );
});
