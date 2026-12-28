import { AddressInfo } from 'node:net';

import { CurrentUser, JwtSigner, PasswordHasher } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import { INestApplication, UseFilters } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { getDataSourceToken } from '@nestjs/typeorm';
import { SubscribeMessage, WebSocketGateway } from '@nestjs/websockets';

import { Redis } from 'ioredis';
import { io, Socket } from 'socket.io-client';
import request from 'supertest';
import { DataSource } from 'typeorm';

import { AppModule } from './../src/app.module.js';
import { configureApp, configureWebSockets } from './../src/app.setup.js';
import { ActiveSessionService } from './../src/auth/active-session.service.js';
import { GameAckFilter } from './../src/game/game-ack.filter.js';
import { GAME_NAMESPACE, PROTOCOL_VERSION } from './../src/game/game.constants.js';
import { REDIS_CLIENT } from './../src/redis/redis.module.js';
import type { User } from './../src/users/user.entity.js';
import { cleanUp } from './support/database.js';

const PASSWORD = 'correct horse battery';

/** An event that only answers who sent it, refused like the game's own events. */
@WebSocketGateway({ namespace: GAME_NAMESPACE })
@UseFilters(GameAckFilter)
class ProbeGateway {
  @Can.Anyone()
  @SubscribeMessage('probe:whoami')
  whoami(@CurrentUser() user: User) {
    return { userId: user.id };
  }
}

interface Instance {
  app: INestApplication;
  url: string;
}

async function startApp(hasher: PasswordHasher): Promise<Instance> {
  const moduleFixture = await Test.createTestingModule({
    imports: [AppModule],
    providers: [ProbeGateway],
  })
    .overrideProvider(PasswordHasher)
    .useValue(hasher)
    .compile();
  const app = moduleFixture.createNestApplication();
  configureApp(app);
  await configureWebSockets(app);
  await app.listen(0, '127.0.0.1');
  const { port } = app.getHttpServer().address() as AddressInfo;
  return { app, url: `http://127.0.0.1:${port}${GAME_NAMESPACE}` };
}

function waitFor<T = unknown>(socket: Socket, event: string): Promise<T> {
  return new Promise((resolve) => socket.once(event, resolve));
}

// Sign-in on the game socket: the handshake token, events checked against the
// session, and sockets closed when their session ends. Two instances share one
// Redis, as behind a load balancer. PostgreSQL and Redis come from Testcontainers.
describe('Game socket authentication (e2e)', () => {
  const hasher = new PasswordHasher({ logN: 10 });
  let first: Instance;
  let second: Instance;
  let dataSource: DataSource;
  let userId: string;
  const sockets: Socket[] = [];

  const login = async (instance = first) => {
    const { body } = await request(instance.app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email: 'alice@example.com', password: PASSWORD })
      .expect(200);
    return (body as { accessToken: string }).accessToken;
  };

  const connect = (token?: string, instance = first, auth: Record<string, unknown> = {}) => {
    const socket = io(instance.url, {
      transports: ['websocket'],
      reconnection: false,
      forceNew: true,
      auth: { ...(token !== undefined && { token }), protocolVersion: PROTOCOL_VERSION, ...auth },
    });
    sockets.push(socket);
    return socket;
  };

  /** A connected socket, or the error of its handshake. */
  const outcome = (socket: Socket) =>
    new Promise<'connected' | { message: string; data?: unknown }>((resolve) => {
      socket.once('connect', () => resolve('connected'));
      socket.once('connect_error', (error: Error & { data?: unknown }) =>
        resolve({ message: error.message, data: error.data }),
      );
    });

  const whoami = (socket: Socket) =>
    new Promise<unknown>((resolve) => {
      socket.once('exception', (error: unknown) => resolve({ exception: error }));
      socket.emit('probe:whoami', {}, (answer: unknown) => resolve(answer));
    });

  /** The session:revoked payload, and whether the server then closed the socket. */
  const revoked = (socket: Socket) =>
    Promise.all([
      waitFor<{ code: string }>(socket, 'session:revoked'),
      waitFor<string>(socket, 'disconnect'),
    ]);

  beforeAll(async () => {
    first = await startApp(hasher);
    second = await startApp(hasher);
    dataSource = first.app.get<DataSource>(getDataSourceToken());
  });

  beforeEach(async () => {
    await cleanUp(dataSource, 'TRUNCATE "users" CASCADE');
    const [{ id }] = (await dataSource.query(
      `INSERT INTO "users" ("email", "nickname", "nicknameNorm", "role", "dataConsentAt",
         "passwordHash", "activatedAt")
       VALUES ('alice@example.com', 'Alice', 'alice', 'player', now(), $1, now()) RETURNING "id"`,
      [await hasher.hash(PASSWORD)],
    )) as [{ id: string }];
    userId = id;
  });

  afterEach(() => {
    sockets.splice(0).forEach((socket) => socket.disconnect());
  });

  afterAll(async () => {
    await first.app.close();
    await second.app.close();
  });

  describe('handshake', () => {
    it('connects with a valid access token', async () => {
      const socket = connect(await login());

      expect(await outcome(socket)).toBe('connected');
      expect(await whoami(socket)).toEqual({ userId });
    });

    it.each([
      ['without a token', undefined],
      ['with a malformed token', 'not-a-token'],
    ])('refuses a socket %s with connect_error UNAUTHORIZED', async (_, token) => {
      expect(await outcome(connect(token))).toEqual({
        message: 'UNAUTHORIZED',
        data: { code: 'UNAUTHORIZED' },
      });
    });

    it('connects with the protocol and any client version', async () => {
      const socket = connect(await login(), first, { clientVersion: 'web 1.4.0\nforged log line' });

      expect(await outcome(socket)).toBe('connected');
    });

    it.each([
      ['without a protocol version', { protocolVersion: undefined }],
      ['with protocol version 0', { protocolVersion: 0 }],
      ['with a protocol version as text', { protocolVersion: '1' }],
      ['with a fractional protocol version', { protocolVersion: 1.5 }],
    ])('refuses a client %s with connect_error UPDATE_REQUIRED', async (_, auth) => {
      expect(await outcome(connect(await login(), first, auth))).toEqual({
        message: 'UPDATE_REQUIRED',
        data: { code: 'UPDATE_REQUIRED', minProtocolVersion: 1, protocolVersion: 1 },
      });
    });

    it('refuses a newer protocol with connect_error UNSUPPORTED_PROTOCOL', async () => {
      expect(await outcome(connect(await login(), first, { protocolVersion: 2 }))).toEqual({
        message: 'UNSUPPORTED_PROTOCOL',
        data: { code: 'UNSUPPORTED_PROTOCOL', minProtocolVersion: 1, protocolVersion: 1 },
      });
    });

    it('checks the protocol before the token: an outdated client without a token must update', async () => {
      expect(await outcome(connect(undefined, first, { protocolVersion: 0 }))).toMatchObject({
        message: 'UPDATE_REQUIRED',
      });
    });

    it('refuses the token of a session another sign-in replaced', async () => {
      const old = await login();
      await login();

      expect(await outcome(connect(old))).toMatchObject({ message: 'UNAUTHORIZED' });
    });

    it('refuses a blocked account', async () => {
      const token = await login();
      await dataSource.query('UPDATE "users" SET "blockedAt" = now()');

      expect(await outcome(connect(token))).toMatchObject({ message: 'UNAUTHORIZED' });
    });
  });

  describe('events', () => {
    it('keep working after the access token expires', async () => {
      const token = await login();
      const { sid } = JSON.parse(Buffer.from(token.split('.')[1]!, 'base64url').toString()) as {
        sid: string;
      };
      const shortLived = new JwtSigner({
        key: process.env.ACCESS_TOKEN_SECRET!,
        ttl: '1s',
      }).sign({ sub: userId, sid });
      const socket = connect(shortLived);
      expect(await outcome(socket)).toBe('connected');

      await new Promise((resolve) => setTimeout(resolve, 2100));

      expect(await whoami(socket)).toEqual({ userId });
    });

    it('are refused once the session has ended, even if nobody told the socket', async () => {
      const socket = connect(await login());
      expect(await outcome(socket)).toBe('connected');

      // Straight in Redis: no revocation is published.
      await first.app.get<Redis>(REDIS_CLIENT).del(`session:user:${userId}`);

      expect(await whoami(socket)).toEqual({ ok: false, code: 'SESSION_ENDED' });
    });

    it('are refused with MISSING_CREDENTIALS once the account is blocked, as over REST', async () => {
      const socket = connect(await login());
      expect(await outcome(socket)).toBe('connected');

      await dataSource.query('UPDATE "users" SET "blockedAt" = now()');

      expect(await whoami(socket)).toEqual({ ok: false, code: 'MISSING_CREDENTIALS' });
    });
  });

  describe('session:revoked', () => {
    it('closes the sockets of a session another sign-in replaced, on every instance', async () => {
      const token = await login();
      const onFirst = connect(token);
      const onSecond = connect(token, second);
      expect(await outcome(onFirst)).toBe('connected');
      expect(await outcome(onSecond)).toBe('connected');

      const both = Promise.all([revoked(onFirst), revoked(onSecond)]);
      const newToken = await login();

      for (const [payload, reason] of await both) {
        expect(payload).toEqual({ code: 'SESSION_REPLACED' });
        expect(reason).toBe('io server disconnect');
      }
      const current = connect(newToken);
      expect(await outcome(current)).toBe('connected');
      expect(await whoami(current)).toEqual({ userId });
    });

    it('closes the sockets of a session that signed out', async () => {
      const token = await login();
      const socket = connect(token);
      expect(await outcome(socket)).toBe('connected');

      const events = revoked(socket);
      await request(first.app.getHttpServer())
        .post('/api/v1/auth/logout')
        .set('Authorization', `Bearer ${token}`)
        .expect(204);

      expect((await events)[0]).toEqual({ code: 'SESSION_ENDED' });
    });

    it('closes every socket of the account when all its sessions end', async () => {
      const socket = connect(await login(), second);
      expect(await outcome(socket)).toBe('connected');

      const events = revoked(socket);
      await first.app.get(ActiveSessionService).endAll(userId);

      expect((await events)[0]).toEqual({ code: 'SESSION_ENDED' });
    });

    it('leaves the sockets of other accounts open', async () => {
      await dataSource.query(
        `INSERT INTO "users" ("email", "nickname", "nicknameNorm", "role", "dataConsentAt",
           "passwordHash", "activatedAt")
         SELECT 'bob@example.com', 'Bob', 'bob', 'player', now(), "passwordHash", now()
         FROM "users" WHERE "nickname" = 'Alice'`,
      );
      const { body } = await request(first.app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({ email: 'bob@example.com', password: PASSWORD })
        .expect(200);
      const [{ id: bobId }] = (await dataSource.query(
        `SELECT "id" FROM "users" WHERE "nickname" = 'Bob'`,
      )) as [{ id: string }];
      const bob = connect((body as { accessToken: string }).accessToken);
      expect(await outcome(bob)).toBe('connected');

      await first.app.get(ActiveSessionService).endAll(userId);

      expect(await whoami(bob)).toEqual({ userId: bobId });
      expect(bob.connected).toBe(true);
    });
  });
});
