import { PasswordHasher } from '@nestjs/authentication';
import { getQueueToken } from '@nestjs/bullmq';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { getDataSourceToken } from '@nestjs/typeorm';

import { Queue } from 'bullmq';
import request from 'supertest';
import { App } from 'supertest/types.js';
import { DataSource } from 'typeorm';

import { AppModule } from './../src/app.module.js';
import { configureApp } from './../src/app.setup.js';
import { MAIL_QUEUE } from './../src/email/email.constants.js';
import { cleanUp } from './support/database.js';
import { linkIn, Mailpit } from './support/mailpit.js';

const EMAIL = 'newcomer@example.com';
const PASSWORD = 'correct horse battery';
// FRONTEND_URL's default: links in emails point at the web app.
const ACTIVATION_PAGE = 'http://localhost:5173/activate';

// The sprint 1 scenario end to end, with the real mail path: the mail queue,
// the SMTP transport and the templates, into Mailpit. PostgreSQL, Redis and
// Mailpit come from Testcontainers.
describe('Sign-up through Mailpit (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  const mailpit = new Mailpit();

  beforeAll(async () => {
    const moduleFixture = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PasswordHasher)
      .useValue(new PasswordHasher({ logN: 10 }))
      .compile();

    app = moduleFixture.createNestApplication();
    configureApp(app);
    await app.init();
    dataSource = app.get<DataSource>(getDataSourceToken());
  });

  beforeEach(async () => {
    await cleanUp(dataSource, 'TRUNCATE "users" CASCADE');
    await mailpit.clear();
  });

  afterAll(async () => {
    await app.get<Queue>(getQueueToken(MAIL_QUEUE)).obliterate({ force: true });
    await app.close();
  });

  it('registers, activates through the emailed link and signs in', async () => {
    const http = () => request(app.getHttpServer());

    await http()
      .post('/api/v1/auth/register')
      .send({ email: EMAIL, nickname: 'Newcomer', dataConsent: true, uiLocale: 'ru' })
      .expect(202);

    const mail = await mailpit.waitForMessageTo(EMAIL);
    expect(mail.From).toEqual({ Name: 'Alias Online', Address: 'no-reply@alias.local' });
    // In the language chosen at registration, as HTML and plain text.
    expect(mail.Subject).toMatch(/[а-яё]/i);
    expect(mail.Text).toContain(ACTIVATION_PAGE);
    const token = linkIn(mail, ACTIVATION_PAGE).searchParams.get('token');
    expect(token).toEqual(expect.any(String));

    // Not before activation.
    const early = await http()
      .post('/api/v1/auth/login')
      .send({ email: EMAIL, password: PASSWORD });
    expect(early.body).toMatchObject({ code: 'ACCOUNT_NOT_ACTIVATED' });

    await http()
      .post('/api/v1/auth/activate')
      .send({ token, password: PASSWORD, passwordConfirmation: PASSWORD })
      .expect(204);

    const login = await http()
      .post('/api/v1/auth/login')
      .send({ email: EMAIL, password: PASSWORD })
      .expect(200);
    const { body } = await http()
      .get('/api/v1/me')
      .set('Authorization', `Bearer ${(login.body as { accessToken: string }).accessToken}`)
      .expect(200);
    expect(body).toMatchObject({
      email: EMAIL,
      nickname: 'Newcomer',
      role: 'player',
      uiLocale: 'ru',
    });

    // The link is single use.
    const again = await http()
      .post('/api/v1/auth/activate')
      .send({ token, password: PASSWORD, passwordConfirmation: PASSWORD })
      .expect(400);
    expect(again.body).toMatchObject({ code: 'TOKEN_INVALID' });
  });
});
