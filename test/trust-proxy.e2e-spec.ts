import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';

import type { Redis } from 'ioredis';
import request from 'supertest';
import { App } from 'supertest/types.js';

import { AppModule } from './../src/app.module.js';
import { configureApp } from './../src/app.setup.js';
import { REDIS_CLIENT } from './../src/redis/redis.module.js';

// Hoisted above the imports, so the configuration is validated with these values.
vi.hoisted(() => {
  vi.stubEnv('THROTTLE_ENABLED', 'true');
  vi.stubEnv('TRUST_PROXY', '1');
});

// Behind one proxy, the rate limits count per client address of X-Forwarded-For.
describe('TRUST_PROXY (e2e)', () => {
  let app: INestApplication<App>;

  let attempt = 0;
  // Another email each time: only the address limit is reached.
  const login = (clientAddress: string) =>
    request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .set('X-Forwarded-For', clientAddress)
      .send({ email: `nobody${attempt++}@example.com`, password: 'correct horse battery' });

  beforeAll(async () => {
    const moduleFixture = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleFixture.createNestApplication();
    configureApp(app);
    await app.init();
    const redis = app.get<Redis>(REDIS_CLIENT);
    const keys = await redis.keys('throttle:*');
    if (keys.length > 0) await redis.del(...keys);
  });

  afterAll(async () => {
    await app.close();
    vi.unstubAllEnvs();
  });

  it('limits each client address that the proxy reports on its own', async () => {
    for (let i = 0; i < 10; i++) {
      await login('203.0.113.7').expect(401);
    }

    await login('203.0.113.7').expect(429);
    await login('203.0.113.8').expect(401);
  });
});
