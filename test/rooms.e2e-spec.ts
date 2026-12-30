import { PasswordHasher } from '@nestjs/authentication';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { getDataSourceToken } from '@nestjs/typeorm';

import type { Subscription } from 'rxjs';
import request from 'supertest';
import { App } from 'supertest/types.js';
import { DataSource } from 'typeorm';

import { AppModule } from './../src/app.module.js';
import { configureApp } from './../src/app.setup.js';
import { ROOM_CODE_PATTERN } from './../src/rooms/rooms.constants.js';
import { RoomsService } from './../src/rooms/rooms.service.js';
import type { RoomChange } from './../src/rooms/rooms.types.js';
import { cleanUp } from './support/database.js';

const PASSWORD = 'correct horse battery';

interface Player {
  id: string;
  nickname: string;
  token: string;
}

interface RoomBody {
  code: string;
  hostId: string;
  status: string;
  version: number;
  players: { userId: string; nickname: string; teamNo: number | null }[];
}

// REST routes of rooms: create, look up, join, leave, and the user's room;
// the team pick, which only the socket calls, through RoomsService.
// PostgreSQL and Redis come from Testcontainers.
describe('Rooms (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  const hasher = new PasswordHasher({ logN: 10 });
  let passwordHash: string;
  let animals: number;
  let food: number;
  let sport: number;
  let alice: Player;
  let bob: Player;
  let carol: Player;
  let rooms: RoomsService;
  let changes: RoomChange[];
  let subscription: Subscription;

  const insertTheme = async (code: string, isActive = true) => {
    const [{ id }] = (await dataSource.query(
      'INSERT INTO "themes" ("code", "isActive") VALUES ($1, $2) RETURNING "id"',
      [code, isActive],
    )) as [{ id: number }];
    await dataSource.query(
      `INSERT INTO "theme_translations" ("themeId", "locale", "title")
       VALUES ($1, 'en', $2 || ' en'), ($1, 'ru', $2 || ' ru'), ($1, 'uk', $2 || ' uk')`,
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

  /** An activated user, signed in. */
  const insertPlayer = async (nickname: string): Promise<Player> => {
    const email = `${nickname.toLowerCase()}@example.com`;
    const [{ id }] = (await dataSource.query(
      `INSERT INTO "users" ("email", "nickname", "nicknameNorm", "role", "dataConsentAt",
         "passwordHash", "activatedAt")
       VALUES ($1, $2::varchar, lower($2::varchar), 'player', now(), $3, now()) RETURNING "id"`,
      [email, nickname, passwordHash],
    )) as [{ id: string }];
    const { body } = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email, password: PASSWORD })
      .expect(200);
    return { id, nickname, token: (body as { accessToken: string }).accessToken };
  };

  const api = (player: Player) => {
    const call = (method: 'get' | 'post', path: string) =>
      request(app.getHttpServer())
        [method](`/api/v1${path}`)
        .set('Authorization', `Bearer ${player.token}`);
    return {
      create: (body: Record<string, unknown>) => call('post', '/rooms').send(body),
      get: (code: string) => call('get', `/rooms/${code}`),
      join: (code: string) => call('post', `/rooms/${code}/join`),
      leave: (code: string) => call('post', `/rooms/${code}/leave`),
      myRoom: () => call('get', '/me/room'),
    };
  };

  const settings = () => ({ language: 'en', themeId: animals, roundSeconds: 60 });

  /** A room created by the player, its code. `changes` then holds only what follows. */
  const createRoom = async (player: Player) => {
    const { body } = await api(player).create(settings()).expect(201);
    const { code } = body as RoomBody;
    changes = changes.filter((change) => change.code !== code);
    return code;
  };

  /** Users who join the room straight in the table, for a full room. */
  const fillRoom = async (code: string, count: number) => {
    await dataSource.query(
      `INSERT INTO "users" ("email", "nickname", "nicknameNorm", "dataConsentAt")
       SELECT 'filler' || n || '@example.com', 'Filler_' || n, 'filler_' || n, now()
       FROM generate_series(1, $1) AS n`,
      [count],
    );
    await dataSource.query(
      `INSERT INTO "room_players" ("roomId", "userId")
       SELECT r."id", u."id" FROM "rooms" r, "users" u
       WHERE r."code" = $1 AND u."nickname" LIKE 'Filler\\_%'`,
      [code],
    );
  };

  /** Users who join the room straight in the table, in a team. */
  const fillTeam = async (code: string, teamNo: number, count: number) => {
    await dataSource.query(
      `INSERT INTO "users" ("email", "nickname", "nicknameNorm", "dataConsentAt")
       SELECT 'team' || $2 || '-' || n || '@example.com', 'Team' || $2 || '_' || n,
         'team' || $2 || '_' || n, now()
       FROM generate_series(1, $1) AS n`,
      [count, String(teamNo)],
    );
    await dataSource.query(
      `INSERT INTO "room_players" ("roomId", "userId", "teamNo")
       SELECT r."id", u."id", $2 FROM "rooms" r, "users" u
       WHERE r."code" = $1 AND u."nickname" LIKE 'Team' || $3 || '\\_%'`,
      [code, teamNo, String(teamNo)],
    );
  };

  /** The error the call failed with: its errorCode, and getResponse() for validation details. */
  const refusal = async (action: Promise<unknown>) =>
    (await action.then(
      () => undefined,
      (error: unknown) => error,
    )) as { errorCode?: string; getResponse?: () => unknown } | undefined;

  const roomRow = async (code: string) =>
    (
      (await dataSource.query(
        'SELECT "status", "closedAt", "ownerId" FROM "rooms" WHERE "code" = $1',
        [code],
      )) as { status: string; closedAt: Date | null; ownerId: string }[]
    )[0];

  beforeAll(async () => {
    const moduleFixture = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PasswordHasher)
      .useValue(hasher)
      .compile();
    app = moduleFixture.createNestApplication();
    configureApp(app);
    await app.init();
    dataSource = app.get<DataSource>(getDataSourceToken());
    rooms = app.get(RoomsService);
    subscription = rooms.changed$.subscribe((change) => changes.push(change));
    passwordHash = await hasher.hash(PASSWORD);

    await cleanUp(
      dataSource,
      'TRUNCATE "words", "theme_translations", "themes" RESTART IDENTITY CASCADE',
    );
    animals = await insertTheme('animals');
    await addWord(animals, 'en', 'cat');
    food = await insertTheme('food');
    await addWord(food, 'ru', 'суп');
    await addWord(food, 'en', 'pie', true);
    sport = await insertTheme('sport', false);
    await addWord(sport, 'en', 'golf');
  });

  beforeEach(async () => {
    await cleanUp(dataSource, 'TRUNCATE "users" CASCADE');
    alice = await insertPlayer('Alice');
    bob = await insertPlayer('Bob');
    carol = await insertPlayer('Carol');
    changes = [];
  });

  afterAll(async () => {
    subscription.unsubscribe();
    await app.close();
  });

  describe('POST /rooms', () => {
    it('creates a lobby with the user as host and only player, without a team', async () => {
      const { body } = await api(alice)
        .create({ language: 'en', themeId: animals, roundSeconds: 90, targetScore: 50 })
        .expect(201);

      expect(body).toEqual({
        code: expect.stringMatching(new RegExp(ROOM_CODE_PATTERN)),
        language: 'en',
        theme: {
          id: animals,
          code: 'animals',
          titles: { en: 'animals en', ru: 'animals ru', uk: 'animals uk' },
        },
        roundSeconds: 90,
        targetScore: 50,
        rules: {
          schemaVersion: 1,
          guessPoints: 1,
          skipPenalty: 1,
          violationPenalty: 1,
          skipLimit: 3,
          streakLength: 5,
          streakBonus: 1,
        },
        status: 'lobby',
        hostId: alice.id,
        createdAt: expect.any(String),
        version: 0,
        players: [
          { userId: alice.id, nickname: 'Alice', teamNo: null, joinedAt: expect.any(String) },
        ],
      });
      expect(changes).toEqual([{ code: (body as RoomBody).code, joined: alice.id }]);
    });

    it('plays to 30 when targetScore is left out', async () => {
      const { body } = await api(alice).create(settings()).expect(201);

      expect(body).toMatchObject({ targetScore: 30 });
    });

    it.each([
      [{ language: 'de' }, 'language', 'INVALID_LOCALE'],
      [{ themeId: 0 }, 'themeId', 'OUT_OF_RANGE'],
      [{ themeId: '1' }, 'themeId', 'MUST_BE_INTEGER'],
      [{ roundSeconds: 45 }, 'roundSeconds', 'INVALID_ROUND_SECONDS'],
      [{ roundSeconds: '60' }, 'roundSeconds', 'INVALID_ROUND_SECONDS'],
      [{ targetScore: 9 }, 'targetScore', 'OUT_OF_RANGE'],
      [{ targetScore: 101 }, 'targetScore', 'OUT_OF_RANGE'],
      [{ targetScore: 30.5 }, 'targetScore', 'MUST_BE_INTEGER'],
      [{ targetScore: null }, 'targetScore', 'MUST_BE_INTEGER'],
      [{ status: 'playing' }, 'status', 'PROPERTY_NOT_ALLOWED'],
    ])('answers 400 for %j', async (change, field, code) => {
      const { body } = await api(alice)
        .create({ ...settings(), ...change })
        .expect(400);

      expect(body).toMatchObject({ code: 'VALIDATION_FAILED', details: [{ field, code }] });
    });

    it.each([
      ['a theme that does not exist', () => ({ themeId: 999 })],
      ['a turned-off theme', () => ({ themeId: sport })],
      ['a theme without words in the language', () => ({ themeId: food, language: 'uk' })],
      ['a theme with only retired words in the language', () => ({ themeId: food })],
    ])('answers 400 THEME_NOT_PLAYABLE for %s', async (_, change) => {
      const { body } = await api(alice)
        .create({ ...settings(), ...change() })
        .expect(400);

      expect(body).toMatchObject({ details: [{ field: 'themeId', code: 'THEME_NOT_PLAYABLE' }] });
    });

    it('answers 409 ALREADY_IN_ROOM to a player of another room, and creates nothing', async () => {
      await createRoom(alice);

      const { body } = await api(alice).create(settings()).expect(409);

      expect(body).toMatchObject({ code: 'ALREADY_IN_ROOM' });
      expect(await dataSource.query('SELECT 1 FROM "rooms"')).toHaveLength(1);
    });

    it('gives every room its own code', async () => {
      const codes = await Promise.all([alice, bob, carol].map((player) => createRoom(player)));

      expect(new Set(codes).size).toBe(3);
    });
  });

  describe('GET /rooms/:code', () => {
    it('shows the room to any signed-in user, whatever the case of the code', async () => {
      const code = await createRoom(alice);

      const { body } = await api(bob).get(code.toLowerCase()).expect(200);

      expect(body).toMatchObject({ code, hostId: alice.id, players: [{ nickname: 'Alice' }] });
    });

    it('answers 404 ROOM_NOT_FOUND for an unknown code', async () => {
      const { body } = await api(alice).get('K7P2QX9M').expect(404);

      expect(body).toMatchObject({ code: 'ROOM_NOT_FOUND' });
    });

    it.each(['K7P2QX9', 'K7P2QX9MM', 'K7P2QX0M', 'K7P2QXIM'])(
      'answers 400 INVALID_ROOM_CODE for %s',
      async (code) => {
        const { body } = await api(alice).get(code).expect(400);

        expect(body).toMatchObject({ details: [{ field: 'code', code: 'INVALID_ROOM_CODE' }] });
      },
    );
  });

  describe('GET /me/room', () => {
    it('answers 204 when the user is in no room', async () => {
      const { body } = await api(alice).myRoom().expect(204);

      expect(body).toEqual({});
    });

    it("returns the user's room", async () => {
      const code = await createRoom(alice);
      await api(bob).join(code).expect(200);

      const { body } = await api(bob).myRoom().expect(200);

      expect(body).toMatchObject({ code, hostId: alice.id });
    });
  });

  describe('POST /rooms/:code/join', () => {
    it('adds the player without a team, after those who joined before', async () => {
      const code = await createRoom(alice);

      await api(bob).join(code).expect(200);
      const { body } = await api(carol).join(code.toLowerCase()).expect(200);

      expect((body as RoomBody).players).toEqual([
        expect.objectContaining({ userId: alice.id, teamNo: null }),
        expect.objectContaining({ userId: bob.id, nickname: 'Bob', teamNo: null }),
        expect.objectContaining({ userId: carol.id, nickname: 'Carol', teamNo: null }),
      ]);
      expect((body as RoomBody).version).toBe(2);
      expect(changes).toEqual([
        { code, joined: bob.id },
        { code, joined: carol.id },
      ]);
    });

    it('changes nothing for a player of the room', async () => {
      const code = await createRoom(alice);
      await api(bob).join(code).expect(200);

      const { body } = await api(bob).join(code).expect(200);

      expect((body as RoomBody).players.map((player) => player.nickname)).toEqual(['Alice', 'Bob']);
      expect((body as RoomBody).version).toBe(1);
      expect(changes).toHaveLength(1);
    });

    it('answers 409 ALREADY_IN_ROOM to a player of another room', async () => {
      const first = await createRoom(alice);
      const second = await createRoom(bob);

      const { body } = await api(alice).join(second).expect(409);

      expect(body).toMatchObject({ code: 'ALREADY_IN_ROOM' });
      expect(((await api(alice).myRoom().expect(200)).body as RoomBody).code).toBe(first);
    });

    it('answers 409 ROOM_IN_GAME while a game is running, but not to its players', async () => {
      const code = await createRoom(alice);
      await dataSource.query(`UPDATE "rooms" SET "status" = 'playing' WHERE "code" = $1`, [code]);

      const { body } = await api(bob).join(code).expect(409);
      await api(alice).join(code).expect(200);

      expect(body).toMatchObject({ code: 'ROOM_IN_GAME' });
    });

    it('answers 409 ROOM_FULL to the 13th player', async () => {
      const code = await createRoom(alice);
      await fillRoom(code, 11);

      const { body } = await api(bob).join(code).expect(409);

      expect(body).toMatchObject({ code: 'ROOM_FULL' });
      expect(changes).toEqual([]);
    });

    it('lets one of two players take the last place', async () => {
      const code = await createRoom(alice);
      await fillRoom(code, 10);

      const statuses = (await Promise.all([api(bob).join(code), api(carol).join(code)])).map(
        ({ status }) => status,
      );

      expect(statuses.sort((a, b) => a - b)).toEqual([200, 409]);
      expect(await dataSource.query('SELECT 1 FROM "room_players"')).toHaveLength(12);
    });

    it('answers 404 ROOM_NOT_FOUND for a closed room', async () => {
      const code = await createRoom(alice);
      await api(alice).leave(code).expect(204);

      const { body } = await api(bob).join(code).expect(404);

      expect(body).toMatchObject({ code: 'ROOM_NOT_FOUND' });
    });
  });

  describe('POST /rooms/:code/leave', () => {
    it('takes the player out; the host stays', async () => {
      const code = await createRoom(alice);
      await api(bob).join(code).expect(200);

      await api(bob).leave(code).expect(204);

      const { body } = await api(alice).get(code).expect(200);
      expect(body).toMatchObject({
        hostId: alice.id,
        version: 2,
        players: [{ nickname: 'Alice' }],
      });
      await api(bob).myRoom().expect(204);
      expect(changes).toEqual([
        { code, joined: bob.id },
        { code, left: bob.id },
      ]);
    });

    it('passes the host to the player who joined first', async () => {
      const code = await createRoom(alice);
      await api(bob).join(code).expect(200);
      await api(carol).join(code).expect(200);

      await api(alice).leave(code).expect(204);

      const { body } = await api(carol).get(code).expect(200);
      expect(body).toMatchObject({ hostId: bob.id, version: 3 });
      expect((body as RoomBody).players.map((player) => player.nickname)).toEqual(['Bob', 'Carol']);
    });

    it('closes the room when the last player leaves; its code stays taken', async () => {
      const code = await createRoom(alice);

      await api(alice).leave(code).expect(204);

      expect(await roomRow(code)).toMatchObject({ status: 'closed', closedAt: expect.any(Date) });
      expect(changes).toEqual([{ code, left: alice.id, closed: true }]);
      await api(alice).get(code).expect(404);
      await api(alice).myRoom().expect(204);
      expect(await createRoom(alice)).not.toBe(code);
    });

    it('lets the player join the room again', async () => {
      const code = await createRoom(alice);
      await api(bob).join(code).expect(200);
      await api(bob).leave(code).expect(204);

      await api(bob).join(code).expect(200);
    });

    it('answers 409 NOT_IN_ROOM to a user who is not a player of the room', async () => {
      const code = await createRoom(alice);
      await createRoom(bob);

      const { body } = await api(bob).leave(code).expect(409);

      expect(body).toMatchObject({ code: 'NOT_IN_ROOM' });
      expect(changes).toEqual([]);
    });

    it('answers 404 ROOM_NOT_FOUND for an unknown code', async () => {
      const { body } = await api(alice).leave('K7P2QX9M').expect(404);

      expect(body).toMatchObject({ code: 'ROOM_NOT_FOUND' });
    });

    it('closes the room once when its last two players leave together', async () => {
      const code = await createRoom(alice);
      await api(bob).join(code).expect(200);

      await Promise.all([api(alice).leave(code).expect(204), api(bob).leave(code).expect(204)]);

      expect(await roomRow(code)).toMatchObject({ status: 'closed' });
    });
  });

  describe('RoomsService.pickTeam', () => {
    const teamOf = async (userId: string) =>
      (
        (await dataSource.query('SELECT "teamNo" FROM "room_players" WHERE "userId" = $1', [
          userId,
        ])) as { teamNo: number | null }[]
      )[0]?.teamNo;

    it('puts the player in a team and lets them switch', async () => {
      const code = await createRoom(alice);

      await rooms.pickTeam(alice.id, code, 2);
      expect(await teamOf(alice.id)).toBe(2);
      await rooms.pickTeam(alice.id, code, 1);

      expect(await teamOf(alice.id)).toBe(1);
      expect(((await api(alice).get(code).expect(200)).body as RoomBody).version).toBe(2);
      expect(changes).toEqual([{ code }, { code }]);
    });

    it('changes nothing when the player picks their own team again', async () => {
      const code = await createRoom(alice);
      await rooms.pickTeam(alice.id, code, 1);

      await rooms.pickTeam(alice.id, code, 1);

      expect(((await api(alice).get(code).expect(200)).body as RoomBody).version).toBe(1);
      expect(changes).toHaveLength(1);
    });

    it('lets a seventh player not in: TEAM_FULL; the other team still has room', async () => {
      const code = await createRoom(alice);
      await fillTeam(code, 1, 6);

      expect(await refusal(rooms.pickTeam(alice.id, code, 1))).toMatchObject({
        errorCode: 'TEAM_FULL',
      });
      await rooms.pickTeam(alice.id, code, 2);

      expect(await teamOf(alice.id)).toBe(2);
    });

    it('gives the last place of a team to one of two players', async () => {
      const code = await createRoom(alice);
      await api(bob).join(code).expect(200);
      await fillTeam(code, 1, 5);

      const results = await Promise.allSettled([
        rooms.pickTeam(alice.id, code, 1),
        rooms.pickTeam(bob.id, code, 1),
      ]);

      expect(results.map((result) => result.status).sort()).toEqual(['fulfilled', 'rejected']);
      expect(
        await dataSource.query('SELECT 1 FROM "room_players" WHERE "teamNo" = 1'),
      ).toHaveLength(6);
    });

    it('refuses while a game is running: ROOM_IN_GAME', async () => {
      const code = await createRoom(alice);
      await dataSource.query(`UPDATE "rooms" SET "status" = 'playing' WHERE "code" = $1`, [code]);

      expect(await refusal(rooms.pickTeam(alice.id, code, 1))).toMatchObject({
        errorCode: 'ROOM_IN_GAME',
      });
      expect(await teamOf(alice.id)).toBeNull();
    });

    it('refuses a user who is not a player of the room: NOT_IN_ROOM', async () => {
      const code = await createRoom(alice);

      expect(await refusal(rooms.pickTeam(bob.id, code, 1))).toMatchObject({
        errorCode: 'NOT_IN_ROOM',
      });
    });

    it('refuses a closed room: ROOM_NOT_FOUND', async () => {
      const code = await createRoom(alice);
      await api(alice).leave(code).expect(204);

      expect(await refusal(rooms.pickTeam(alice.id, code, 1))).toMatchObject({
        errorCode: 'ROOM_NOT_FOUND',
      });
    });
  });

  describe('RoomsService.changeSettings', () => {
    const roomOf = async (player: Player, code: string) =>
      (await api(player).get(code).expect(200)).body as RoomBody & {
        language: string;
        theme: { id: number };
        roundSeconds: number;
        targetScore: number;
      };

    it('changes what the host sends and leaves the rest', async () => {
      const code = await createRoom(alice);

      await rooms.changeSettings(alice.id, code, { roundSeconds: 90, targetScore: 50 });

      expect(await roomOf(alice, code)).toMatchObject({
        language: 'en',
        theme: { id: animals },
        roundSeconds: 90,
        targetScore: 50,
        version: 1,
      });
      expect(changes).toEqual([{ code }]);
    });

    it('changes the language and the theme together', async () => {
      const code = await createRoom(alice);

      await rooms.changeSettings(alice.id, code, { language: 'ru', themeId: food });

      expect(await roomOf(alice, code)).toMatchObject({ language: 'ru', theme: { id: food } });
    });

    it.each([
      ['a language the theme has no words in', () => ({ language: 'ru' as const })],
      ['a theme without live words in the language', () => ({ themeId: food })],
      ['an inactive theme', () => ({ themeId: sport })],
    ])('refuses %s: THEME_NOT_PLAYABLE, and changes nothing', async (_, settings) => {
      const code = await createRoom(alice);

      const error = await refusal(rooms.changeSettings(alice.id, code, settings()));

      expect(error?.getResponse?.()).toMatchObject({
        details: [{ field: 'themeId', code: 'THEME_NOT_PLAYABLE' }],
      });
      expect(await roomOf(alice, code)).toMatchObject({
        language: 'en',
        theme: { id: animals },
        version: 0,
      });
    });

    it('changes nothing when the room already has these settings', async () => {
      const code = await createRoom(alice);

      await rooms.changeSettings(alice.id, code, { language: 'en', roundSeconds: 60 });

      expect((await roomOf(alice, code)).version).toBe(0);
      expect(changes).toEqual([]);
    });

    it('refuses no setting at all: NOTHING_TO_UPDATE', async () => {
      const code = await createRoom(alice);

      const error = await refusal(rooms.changeSettings(alice.id, code, {}));

      expect(error?.getResponse?.()).toMatchObject({
        details: [{ field: '', code: 'NOTHING_TO_UPDATE' }],
      });
    });

    it('refuses a player who is not the host: NOT_HOST', async () => {
      const code = await createRoom(alice);
      await api(bob).join(code).expect(200);

      expect(await refusal(rooms.changeSettings(bob.id, code, { targetScore: 50 }))).toMatchObject({
        errorCode: 'NOT_HOST',
      });
    });

    it('refuses a user who is not a player of the room: NOT_IN_ROOM', async () => {
      const code = await createRoom(alice);

      expect(await refusal(rooms.changeSettings(bob.id, code, { targetScore: 50 }))).toMatchObject({
        errorCode: 'NOT_IN_ROOM',
      });
    });

    it('refuses while a game is running: ROOM_IN_GAME', async () => {
      const code = await createRoom(alice);
      await dataSource.query(`UPDATE "rooms" SET "status" = 'playing' WHERE "code" = $1`, [code]);

      expect(
        await refusal(rooms.changeSettings(alice.id, code, { targetScore: 50 })),
      ).toMatchObject({ errorCode: 'ROOM_IN_GAME' });
    });
  });

  describe('RoomsService.kick', () => {
    it('removes the player, who may join again', async () => {
      const code = await createRoom(alice);
      await api(bob).join(code).expect(200);

      await rooms.kick(alice.id, code, bob.id);

      const { body } = await api(alice).get(code).expect(200);
      expect(body).toMatchObject({ hostId: alice.id, version: 2, players: [{ userId: alice.id }] });
      expect(changes).toEqual([
        { code, joined: bob.id },
        { code, left: bob.id, kicked: true },
      ]);
      await api(bob).myRoom().expect(204);
      await api(bob).join(code).expect(200);
    });

    it('refuses the host themselves: CANNOT_KICK_SELF', async () => {
      const code = await createRoom(alice);

      expect(await refusal(rooms.kick(alice.id, code, alice.id))).toMatchObject({
        errorCode: 'CANNOT_KICK_SELF',
      });
    });

    it('refuses a user who is not a player of the room: PLAYER_NOT_FOUND', async () => {
      const code = await createRoom(alice);
      await createRoom(bob);

      expect(await refusal(rooms.kick(alice.id, code, bob.id))).toMatchObject({
        errorCode: 'PLAYER_NOT_FOUND',
      });
      expect(changes).toEqual([]);
    });

    it('refuses a player who is not the host: NOT_HOST', async () => {
      const code = await createRoom(alice);
      await api(bob).join(code).expect(200);

      expect(await refusal(rooms.kick(bob.id, code, alice.id))).toMatchObject({
        errorCode: 'NOT_HOST',
      });
    });

    it('refuses while a game is running: ROOM_IN_GAME', async () => {
      const code = await createRoom(alice);
      await api(bob).join(code).expect(200);
      await dataSource.query(`UPDATE "rooms" SET "status" = 'playing' WHERE "code" = $1`, [code]);

      expect(await refusal(rooms.kick(alice.id, code, bob.id))).toMatchObject({
        errorCode: 'ROOM_IN_GAME',
      });
    });
  });

  describe('RoomsService.passHost', () => {
    it('hands the host rights to the player', async () => {
      const code = await createRoom(alice);
      await api(bob).join(code).expect(200);

      await rooms.passHost(alice.id, code, bob.id);

      expect((await api(alice).get(code).expect(200)).body).toMatchObject({
        hostId: bob.id,
        version: 2,
      });
      expect(await refusal(rooms.kick(alice.id, code, bob.id))).toMatchObject({
        errorCode: 'NOT_HOST',
      });
      await rooms.kick(bob.id, code, alice.id);
    });

    it('changes nothing when the host names themselves', async () => {
      const code = await createRoom(alice);

      await rooms.passHost(alice.id, code, alice.id);

      expect(((await api(alice).get(code).expect(200)).body as RoomBody).version).toBe(0);
      expect(changes).toEqual([]);
    });

    it('refuses a user who is not a player of the room: PLAYER_NOT_FOUND', async () => {
      const code = await createRoom(alice);

      expect(await refusal(rooms.passHost(alice.id, code, bob.id))).toMatchObject({
        errorCode: 'PLAYER_NOT_FOUND',
      });
    });

    it('refuses while a game is running: ROOM_IN_GAME', async () => {
      const code = await createRoom(alice);
      await api(bob).join(code).expect(200);
      await dataSource.query(`UPDATE "rooms" SET "status" = 'playing' WHERE "code" = $1`, [code]);

      expect(await refusal(rooms.passHost(alice.id, code, bob.id))).toMatchObject({
        errorCode: 'ROOM_IN_GAME',
      });
    });
  });
});
