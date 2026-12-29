import { PasswordHasher } from '@nestjs/authentication';
import { Controller, Get, INestApplication, type Type } from '@nestjs/common';
import { DiscoveryService } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { getDataSourceToken } from '@nestjs/typeorm';

import request from 'supertest';
import { App } from 'supertest/types.js';
import { DataSource } from 'typeorm';

import { AppModule } from './../src/app.module.js';
import { configureApp } from './../src/app.setup.js';
import { Roles, ROLES_METADATA } from './../src/auth/roles.decorator.js';
import { createOpenApiDocument } from './../src/docs/swagger.setup.js';
import type { UserRole } from './../src/users/user.types.js';
import { cleanUp } from './support/database.js';

// Where @nestjs/authentication and @nestjs/authorization record a route's
// access. Not exported; the first is a registry symbol meant to be read by
// other packages. If a key changes, every route shows up as undeclared below.
const PUBLIC_METADATA = Symbol.for('@nestjs/authentication:public');
const CAN_ANYONE_METADATA = 'authorization:can-anyone';
const CAN_METADATA = 'authorization:can';

const PASSWORD = 'correct horse battery';
const ROOM_CODE = 'K7P2QX9M';
const HTTP_METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const;

type Access = { kind: 'public' } | { kind: 'signedIn'; roles?: UserRole[] } | { kind: 'none' };

interface Route {
  method: (typeof HTTP_METHODS)[number];
  path: string;
  handler: string;
  access: Access;
}

/** Routes that exist only here: an admin route and one that declares nothing. */
@Controller('access-probe')
class AccessProbeController {
  @Get('admin')
  @Roles('admin')
  admin() {
    return { ok: true };
  }

  @Get('undeclared')
  undeclared() {
    return { ok: true };
  }
}

/** The same reading of the metadata as AuthorizationGuard's (method first, then class). */
function accessOf(type: Type, handler: object): Access {
  const read = (key: string | symbol, target: object): unknown => Reflect.getMetadata(key, target);
  const methodPublic = read(PUBLIC_METADATA, handler);
  if (
    methodPublic === true ||
    (methodPublic === undefined && read(PUBLIC_METADATA, type) === true)
  ) {
    return { kind: 'public' };
  }
  const roles = (read(ROLES_METADATA, handler) ?? read(ROLES_METADATA, type)) as
    UserRole[] | undefined;
  if (roles) return { kind: 'signedIn', roles };
  const anyone =
    read(CAN_ANYONE_METADATA, handler) === true || read(CAN_ANYONE_METADATA, type) === true;
  const checks = [
    ...((read(CAN_METADATA, type) as unknown[] | undefined) ?? []),
    ...((read(CAN_METADATA, handler) as unknown[] | undefined) ?? []),
  ];
  return anyone || checks.length > 0 ? { kind: 'signedIn' } : { kind: 'none' };
}

// The technical spec (D5) asks for a test that walks every route and fails on
// one without an explicit access marking. PostgreSQL and Redis come from Testcontainers.
describe('Access matrix (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let routes: Route[];
  const tokens: Partial<Record<UserRole, string>> = {};
  const hasher = new PasswordHasher({ logN: 10 });

  const send = (route: Pick<Route, 'method' | 'path'>, token?: string) => {
    // Path parameters get a value of the right shape; the guards answer before any
    // lookup. A room code is the code of a room both users are in, so its GET routes answer 200.
    const path = route.path
      .replaceAll('{code}', ROOM_CODE)
      .replaceAll(/\{[^}]+\}/g, '00000000-0000-4000-8000-000000000000');
    const call = request(app.getHttpServer())[route.method](path);
    return token ? call.set('Authorization', `Bearer ${token}`) : call;
  };

  const insertUser = async (email: string, nickname: string, role: UserRole) => {
    await dataSource.query(
      `INSERT INTO "users" ("email", "nickname", "nicknameNorm", "role", "dataConsentAt",
         "passwordHash", "activatedAt")
       VALUES ($1, $2, $3, $4, now(), $5, now())`,
      [email, nickname, nickname.toLowerCase(), role, await hasher.hash(PASSWORD)],
    );
    const { body } = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email, password: PASSWORD })
      .expect(200);
    return (body as { accessToken: string }).accessToken;
  };

  beforeAll(async () => {
    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule],
      controllers: [AccessProbeController],
    })
      .overrideProvider(PasswordHasher)
      .useValue(hasher)
      .compile();

    app = moduleFixture.createNestApplication();
    configureApp(app);
    await app.init();
    dataSource = app.get<DataSource>(getDataSourceToken());

    // Every route the app serves, from the OpenAPI document (operationId is
    // Controller_method, then _v1 on versioned routes), matched to its handler
    // for the access metadata.
    const controllers = new Map(
      app
        .get(DiscoveryService)
        .getControllers()
        .map(({ metatype }) => [(metatype as Type).name, metatype as Type]),
    );
    routes = [];
    for (const [path, item] of Object.entries(createOpenApiDocument(app).paths)) {
      for (const method of HTTP_METHODS) {
        const operationId = item[method]?.operationId;
        if (!operationId) continue;
        const [controllerName, methodName] = operationId.split('_') as [string, string];
        const type = controllers.get(controllerName);
        const handler = type?.prototype[methodName] as object | undefined;
        if (!type || !handler) continue; // the OpenAPI document's own route
        routes.push({
          method,
          path,
          handler: `${controllerName}_${methodName}`,
          access: accessOf(type, handler),
        });
      }
    }

    await cleanUp(dataSource, 'TRUNCATE "users" CASCADE');
    tokens.player = await insertUser('player@example.com', 'Player_1', 'player');
    tokens.admin = await insertUser('admin@example.com', 'Admin_1', 'admin');

    await cleanUp(
      dataSource,
      'TRUNCATE "words", "theme_translations", "themes" RESTART IDENTITY CASCADE',
    );
    await dataSource.query(`INSERT INTO "themes" ("code") VALUES ('animals')`);
    await dataSource.query(
      `INSERT INTO "words" ("themeId", "language", "text", "textNorm") VALUES (1, 'en', 'cat', 'cat')`,
    );
    await dataSource.query(
      `INSERT INTO "rooms" ("code", "ownerId", "language", "themeId", "roundSeconds", "rules")
       SELECT $1, "id", 'en', 1, 60, '{}' FROM "users" WHERE "nickname" = 'Player_1'`,
      [ROOM_CODE],
    );
    await dataSource.query(
      `INSERT INTO "room_players" ("roomId", "userId") SELECT r."id", u."id" FROM "rooms" r, "users" u`,
    );
  });

  afterAll(async () => {
    await app.close();
  });

  const appRoutes = () => routes.filter((route) => !route.handler.startsWith('AccessProbe'));

  it('finds the routes of every controller', () => {
    expect(appRoutes().map((route) => route.handler)).toEqual(
      expect.arrayContaining(['AuthController_login', 'MeController_me', 'HealthController_live']),
    );
  });

  it('every route declares who may call it: @Public(), @Can.Anyone() or @Roles()', () => {
    const undeclared = appRoutes().filter((route) => route.access.kind === 'none');

    expect(undeclared.map((route) => route.handler)).toEqual([]);
  });

  it('every route that is not public answers 401 MISSING_CREDENTIALS without a token', async () => {
    const answers: string[] = [];
    for (const route of appRoutes()) {
      const { status, body } = await send(route);
      const code = (body as { code?: string }).code;
      const locked = status === 401 && code === 'MISSING_CREDENTIALS';
      if (locked === (route.access.kind === 'public')) {
        answers.push(`${route.method.toUpperCase()} ${route.path}: ${status} ${code}`);
      }
    }

    expect(answers).toEqual([]);
  });

  it('every role route answers 403 FORBIDDEN to a signed-in user without the role', async () => {
    const answers: string[] = [];
    for (const route of routes) {
      if (route.access.kind !== 'signedIn' || !route.access.roles) continue;
      for (const role of ['player', 'admin'] as const) {
        if (route.access.roles.includes(role)) continue;
        const { status, body } = await send(route, tokens[role]);
        if (status !== 403 || (body as { code?: string }).code !== 'FORBIDDEN') {
          answers.push(`${role} ${route.method.toUpperCase()} ${route.path}: ${status}`);
        }
      }
    }

    expect(routes.some((route) => route.handler === 'AccessProbeController_admin')).toBe(true);
    expect(answers).toEqual([]);
  });

  it('every GET route a role may call answers it with 200', async () => {
    const answers: string[] = [];
    for (const route of routes) {
      if (route.method !== 'get' || route.access.kind !== 'signedIn') continue;
      for (const role of ['player', 'admin'] as const) {
        if (route.access.roles && !route.access.roles.includes(role)) continue;
        const { status } = await send(route, tokens[role]);
        if (status !== 200) answers.push(`${role} GET ${route.path}: ${status}`);
      }
    }

    expect(answers).toEqual([]);
  });

  it('lets an admin call an admin route', async () => {
    const { body } = await send(
      { method: 'get', path: '/api/v1/access-probe/admin' },
      tokens.admin,
    ).expect(200);

    expect(body).toEqual({ ok: true });
  });

  it('answers 403 FORBIDDEN on a route that declares nothing, even to an admin', async () => {
    for (const token of [tokens.player, tokens.admin]) {
      const { body } = await send(
        { method: 'get', path: '/api/v1/access-probe/undeclared' },
        token,
      ).expect(403);

      expect(body).toEqual({ statusCode: 403, code: 'FORBIDDEN', message: 'Forbidden' });
    }
  });

  it('applies a role change on the next request, with the same token', async () => {
    const adminRoute = { method: 'get', path: '/api/v1/access-probe/admin' } as const;

    try {
      await dataSource.query(`UPDATE "users" SET "role" = 'admin' WHERE "nickname" = 'Player_1'`);
      await send(adminRoute, tokens.player).expect(200);
    } finally {
      await dataSource.query(`UPDATE "users" SET "role" = 'player' WHERE "nickname" = 'Player_1'`);
    }
    await send(adminRoute, tokens.player).expect(403);
  });

  it('answers 401 to a blocked admin on an admin route', async () => {
    const adminRoute = { method: 'get', path: '/api/v1/access-probe/admin' } as const;

    try {
      await dataSource.query(`UPDATE "users" SET "blockedAt" = now() WHERE "nickname" = 'Admin_1'`);
      await send(adminRoute, tokens.admin).expect(401);
    } finally {
      await dataSource.query(`UPDATE "users" SET "blockedAt" = NULL WHERE "nickname" = 'Admin_1'`);
    }
  });

  it('lists the roles of an admin route in the OpenAPI document', () => {
    const operation = createOpenApiDocument(app).paths['/api/v1/access-probe/admin']?.get;

    expect(operation).toMatchObject({ 'x-roles': ['admin'] });
    expect(operation?.responses).toHaveProperty('403');
  });
});
