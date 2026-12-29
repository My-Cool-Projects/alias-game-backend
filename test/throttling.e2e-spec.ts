import { PasswordHasher } from '@nestjs/authentication';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { getDataSourceToken } from '@nestjs/typeorm';

import type { Redis } from 'ioredis';
import request from 'supertest';
import { App } from 'supertest/types.js';
import { DataSource } from 'typeorm';

import { AppModule } from './../src/app.module.js';
import { configureApp } from './../src/app.setup.js';
import { createOpenApiDocument } from './../src/docs/swagger.setup.js';
import { REDIS_CLIENT } from './../src/redis/redis.module.js';
import { cleanUp } from './support/database.js';

// The other suites run with the limits off (vitest.config.e2e.ts). Hoisted
// above the imports, so the configuration is validated with this value.
vi.hoisted(() => {
  vi.stubEnv('THROTTLE_ENABLED', 'true');
});

const PASSWORD = 'correct horse battery';
const TOO_MANY = {
  statusCode: 429,
  code: 'TOO_MANY_REQUESTS',
  message: 'Too many requests, try again later',
};

// PostgreSQL and Redis come from Testcontainers.
describe('Rate limits (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let redis: Redis;
  const hasher = new PasswordHasher({ logN: 10 });

  const login = (email: string, password: string) =>
    request(app.getHttpServer()).post('/api/v1/auth/login').send({ email, password });

  const insertUser = async (email: string, nickname: string) => {
    await dataSource.query(
      `INSERT INTO "users"
         ("email", "nickname", "nicknameNorm", "dataConsentAt", "passwordHash", "activatedAt")
       VALUES ($1, $2, $3, now(), $4, now())`,
      [email, nickname, nickname.toLowerCase(), await hasher.hash(PASSWORD)],
    );
  };

  const expectTooMany = (response: request.Response, maxSeconds: number) => {
    expect(response.status).toBe(429);
    expect(response.body).toEqual(TOO_MANY);
    const retryAfter = Number(response.get('Retry-After'));
    expect(retryAfter).toBeGreaterThan(0);
    expect(retryAfter).toBeLessThanOrEqual(maxSeconds);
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
    redis = app.get<Redis>(REDIS_CLIENT);
  });

  beforeEach(async () => {
    await cleanUp(dataSource, 'TRUNCATE "users" CASCADE');
    const keys = await redis.keys('throttle:*');
    if (keys.length > 0) await redis.del(...keys);
  });

  afterAll(async () => {
    await app.close();
    vi.unstubAllEnvs();
  });

  it('allows 10 sign-ins per address in 15 minutes, whatever X-Forwarded-For says', async () => {
    for (let i = 0; i < 10; i++) {
      // Other emails each time: only the address limit is reached.
      await login(`nobody${i}@example.com`, PASSWORD)
        .set('X-Forwarded-For', `203.0.113.${i}`)
        .expect(401);
    }

    expectTooMany(
      await login('nobody@example.com', PASSWORD).set('X-Forwarded-For', '198.51.100.1'),
      15 * 60,
    );
  });

  it('refuses sign-in with an email after 5 failures, even with the right password', async () => {
    await insertUser('player@example.com', 'Player_1');
    for (let i = 0; i < 5; i++) {
      await login('player@example.com', 'wrong password').expect(401);
    }

    expectTooMany(await login('Player@Example.com', PASSWORD), 15 * 60);
  });

  it('starts the failures of an email over after a sign-in', async () => {
    await insertUser('player@example.com', 'Player_1');
    for (let i = 0; i < 4; i++) {
      await login('player@example.com', 'wrong password').expect(401);
    }
    await login('player@example.com', PASSWORD).expect(200);
    for (let i = 0; i < 4; i++) {
      await login('player@example.com', 'wrong password').expect(401);
    }

    await login('player@example.com', PASSWORD).expect(200);
  });

  it('keeps emails out of the Redis keys', async () => {
    await login('player@example.com', 'wrong password').expect(401);

    const keys = await redis.keys('throttle:*');
    expect(keys.length).toBeGreaterThan(0);
    expect(keys.join(' ')).not.toContain('example.com');
  });

  it('sends at most 5 account emails to one address in 15 minutes, across routes', async () => {
    await insertUser('player@example.com', 'Player_1');
    const post = (path: string, body: object) =>
      request(app.getHttpServer()).post(`/api/v1/auth/${path}`).send(body);

    for (let i = 0; i < 3; i++) {
      await post('password/forgot', { email: 'player@example.com' }).expect(202);
    }
    // Counted although refused: it names the address too.
    for (let i = 0; i < 2; i++) {
      await post('activation/resend', { email: 'player@example.com' }).expect(409);
    }

    expectTooMany(
      await post('register', {
        email: 'player@example.com',
        nickname: 'Player_2',
        dataConsent: true,
      }),
      15 * 60,
    );
  });

  it('counts a signed-in user apart from other users at the same address', async () => {
    await insertUser('one@example.com', 'Player_1');
    await insertUser('two@example.com', 'Player_2');
    const tokenOf = async (email: string) =>
      ((await login(email, PASSWORD).expect(200)).body as { accessToken: string }).accessToken;
    const [one, two] = [await tokenOf('one@example.com'), await tokenOf('two@example.com')];
    const changePassword = (token: string) =>
      request(app.getHttpServer())
        .post('/api/v1/me/password')
        .set('Authorization', `Bearer ${token}`)
        .send({
          currentPassword: 'wrong password',
          password: 'new staple battery',
          passwordConfirmation: 'new staple battery',
        });

    for (let i = 0; i < 5; i++) {
      await changePassword(one).expect(400);
    }

    expectTooMany(await changePassword(one), 15 * 60);
    await changePassword(two).expect(400);
  });

  it('allows 100 requests a minute on a route without its own limit', async () => {
    for (let i = 0; i < 100; i++) {
      await request(app.getHttpServer()).get('/api/v1').expect(200);
    }

    expectTooMany(await request(app.getHttpServer()).get('/api/v1'), 60);
  });

  it('never limits the health probe', async () => {
    for (let i = 0; i < 110; i++) {
      await request(app.getHttpServer()).get('/health').expect(200);
    }
  });

  it('documents the 429 of a limited route', () => {
    const operation = createOpenApiDocument(app).paths['/api/v1/auth/login']?.post;

    expect(operation?.responses).toHaveProperty('429');
  });
});
