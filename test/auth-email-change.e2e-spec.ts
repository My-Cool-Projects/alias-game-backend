import { PasswordHasher } from '@nestjs/authentication';
import { getQueueToken } from '@nestjs/bullmq';
import { INestApplication } from '@nestjs/common';
import { InMemoryMailTransport, MailTransport } from '@nestjs/mail';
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

const OLD_EMAIL = 'player@example.com';
const NEW_EMAIL = 'new.address@example.com';
const PASSWORD = 'correct horse battery';

// PostgreSQL and Redis come from Testcontainers; SMTP is an in-memory mailbox.
describe('Email change (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let mailbox: InMemoryMailTransport;
  let accessToken: string;
  let userId: string;
  // Cheap parameters: the default cost (~0.3 s a hash) would slow the suite down.
  const hasher = new PasswordHasher({ logN: 10 });

  const requestChange = (body: object = { email: NEW_EMAIL, currentPassword: PASSWORD }) =>
    request(app.getHttpServer())
      .post('/api/v1/me/email')
      .set('Authorization', `Bearer ${accessToken}`)
      .send(body);

  const confirm = (token: string) =>
    request(app.getHttpServer()).post('/api/v1/auth/email/confirm').send({ token });

  const login = (email: string) =>
    request(app.getHttpServer()).post('/api/v1/auth/login').send({ email, password: PASSWORD });

  const insertUser = async (email: string, nickname: string): Promise<string> => {
    const [{ id }] = (await dataSource.query(
      `INSERT INTO "users"
         ("email", "nickname", "nicknameNorm", "dataConsentAt", "passwordHash", "activatedAt")
       VALUES ($1, $2, $3, now(), $4, now())
       RETURNING "id"`,
      [email, nickname, nickname.toLowerCase(), await hasher.hash(PASSWORD)],
    )) as [{ id: string }];
    return id;
  };

  /** Asks for the change and returns the token of the link sent to NEW_EMAIL. */
  const requestToken = async (): Promise<string> => {
    mailbox.clear();
    await requestChange().expect(202);
    const mail = await vi.waitFor(() => mailbox.assertSent({ to: NEW_EMAIL }));
    const token = mail.link('/confirm-email').searchParams.get('token');
    if (!token) throw new Error('No token in the confirmation link');
    return token;
  };

  const emailOf = async (id: string): Promise<string> => {
    const [row] = (await dataSource.query(`SELECT "email" FROM "users" WHERE "id" = $1`, [id])) as [
      { email: string },
    ];
    return row.email;
  };

  beforeAll(async () => {
    mailbox = new InMemoryMailTransport();
    const moduleFixture = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(MailTransport)
      .useValue(mailbox)
      .overrideProvider(PasswordHasher)
      .useValue(hasher)
      .compile();

    app = moduleFixture.createNestApplication();
    configureApp(app);
    await app.init();
    dataSource = app.get<DataSource>(getDataSourceToken());
  });

  beforeEach(async () => {
    await cleanUp(dataSource, 'TRUNCATE "users" CASCADE');
    mailbox.clear();
    userId = await insertUser(OLD_EMAIL, 'Player_1');
    const { body } = await login(OLD_EMAIL).expect(200);
    accessToken = (body as { accessToken: string }).accessToken;
  });

  afterAll(async () => {
    await app.get<Queue>(getQueueToken(MAIL_QUEUE)).obliterate({ force: true });
    await app.close();
  });

  describe('POST /api/v1/me/email', () => {
    it('emails a link valid for 24 hours to the new address and keeps the old email', async () => {
      await requestChange({ email: ' New.Address@Example.com ', currentPassword: PASSWORD }).expect(
        202,
      );

      const mail = await vi.waitFor(() => mailbox.assertSent({ to: NEW_EMAIL }));
      expect(mail.subject).toBe('Confirm your new Alias Online email');
      expect(mail.text).toContain('24 hours');
      expect(await emailOf(userId)).toBe(OLD_EMAIL);
      await login(OLD_EMAIL).expect(200);
    });

    it('answers 400 INVALID_CURRENT_PASSWORD for a wrong password and sends nothing', async () => {
      const { body } = await requestChange({
        email: NEW_EMAIL,
        currentPassword: 'wrong password',
      }).expect(400);

      expect(body).toMatchObject({ code: 'INVALID_CURRENT_PASSWORD' });
      // Refused before anything is queued, and nothing is stored to send later.
      mailbox.assertNotSent({ to: NEW_EMAIL });
      const [{ count }] = (await dataSource.query(
        `SELECT count(*)::int AS "count" FROM "email_tokens" WHERE "purpose" = 'emailChange'`,
      )) as [{ count: number }];
      expect(count).toBe(0);
    });

    it('answers 400 SAME_EMAIL for the current address', async () => {
      const { body } = await requestChange({
        email: 'PLAYER@example.com',
        currentPassword: PASSWORD,
      }).expect(400);

      expect(body).toMatchObject({
        code: 'VALIDATION_FAILED',
        details: [{ field: 'email', code: 'SAME_EMAIL' }],
      });
    });

    it('answers 409 EMAIL_TAKEN for an address of another account', async () => {
      await insertUser(NEW_EMAIL, 'Other');

      const { body } = await requestChange().expect(409);

      expect(body).toMatchObject({ code: 'EMAIL_TAKEN' });
    });

    it('answers 400 VALIDATION_FAILED for an invalid body', async () => {
      const { body } = await requestChange({ email: 'not-an-email', currentPassword: '' }).expect(
        400,
      );

      expect(body).toMatchObject({
        code: 'VALIDATION_FAILED',
        details: expect.arrayContaining([
          { field: 'email', code: 'INVALID_EMAIL' },
          { field: 'currentPassword', code: 'MUST_NOT_BE_EMPTY' },
        ]),
      });
    });

    it('answers 401 without an access token', async () => {
      await request(app.getHttpServer())
        .post('/api/v1/me/email')
        .send({ email: NEW_EMAIL, currentPassword: PASSWORD })
        .expect(401);
    });
  });

  describe('POST /api/v1/auth/email/confirm', () => {
    it('moves the account to the new address and tells the old one', async () => {
      const token = await requestToken();
      mailbox.clear();

      await confirm(token).expect(204);

      expect(await emailOf(userId)).toBe(NEW_EMAIL);
      await login(NEW_EMAIL).expect(200);
      await login(OLD_EMAIL).expect(401);
      const notice = await vi.waitFor(() => mailbox.assertSent({ to: OLD_EMAIL }));
      expect(notice.subject).toBe('Your Alias Online email has been changed');
      expect(notice.text).toContain('n***@example.com');
      expect(notice.text).not.toContain(NEW_EMAIL);
    });

    it('keeps the session signed in', async () => {
      await confirm(await requestToken()).expect(204);

      const { body } = await request(app.getHttpServer())
        .get('/api/v1/me')
        .set('Authorization', `Bearer ${accessToken}`)
        .expect(200);
      expect(body).toMatchObject({ email: NEW_EMAIL });
    });

    it('accepts a link once', async () => {
      const token = await requestToken();
      await confirm(token).expect(204);

      const { body } = await confirm(token).expect(400);

      expect(body).toMatchObject({ code: 'TOKEN_INVALID' });
    });

    it('accepts only the latest link', async () => {
      const first = await requestToken();
      const second = await requestToken();

      await confirm(first).expect(400);
      await confirm(second).expect(204);
    });

    it('answers 400 TOKEN_EXPIRED after 24 hours', async () => {
      const token = await requestToken();
      await dataSource.query(`UPDATE "email_tokens" SET "expiresAt" = now() - interval '1 second'`);

      const { body } = await confirm(token).expect(400);

      expect(body).toMatchObject({ code: 'TOKEN_EXPIRED' });
    });

    it('answers 409 EMAIL_TAKEN when another account took the address meanwhile', async () => {
      const token = await requestToken();
      await insertUser(NEW_EMAIL, 'Other');

      const { body } = await confirm(token).expect(409);

      expect(body).toMatchObject({ code: 'EMAIL_TAKEN' });
      expect(await emailOf(userId)).toBe(OLD_EMAIL);
    });

    it('answers 403 ACCOUNT_BLOCKED when the account was blocked meanwhile', async () => {
      const token = await requestToken();
      await dataSource.query(`UPDATE "users" SET "blockedAt" = now() WHERE "id" = $1`, [userId]);

      const { body } = await confirm(token).expect(403);

      expect(body).toMatchObject({ code: 'ACCOUNT_BLOCKED' });
      expect(await emailOf(userId)).toBe(OLD_EMAIL);
    });

    it('stops a reset link sent to the old address', async () => {
      await request(app.getHttpServer())
        .post('/api/v1/auth/password/forgot')
        .send({ email: OLD_EMAIL })
        .expect(202);
      const resetMail = await vi.waitFor(() => mailbox.assertSent({ to: OLD_EMAIL }));
      const resetToken = resetMail.link('/reset').searchParams.get('token') ?? '';

      await confirm(await requestToken()).expect(204);

      const { body } = await request(app.getHttpServer())
        .post('/api/v1/auth/password/reset')
        .send({
          token: resetToken,
          password: 'new password!',
          passwordConfirmation: 'new password!',
        })
        .expect(400);
      expect(body).toMatchObject({ code: 'TOKEN_INVALID' });
    });

    it('does not take a password reset link', async () => {
      await request(app.getHttpServer())
        .post('/api/v1/auth/password/forgot')
        .send({ email: OLD_EMAIL })
        .expect(202);
      const resetMail = await vi.waitFor(() => mailbox.assertSent({ to: OLD_EMAIL }));

      const { body } = await confirm(
        resetMail.link('/reset').searchParams.get('token') ?? '',
      ).expect(400);

      expect(body).toMatchObject({ code: 'TOKEN_INVALID' });
    });
  });
});
