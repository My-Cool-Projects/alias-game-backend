import { PasswordHasher } from '@nestjs/authentication';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { getDataSourceToken } from '@nestjs/typeorm';

import request from 'supertest';
import { App } from 'supertest/types.js';
import { DataSource } from 'typeorm';

import { AppModule } from './../src/app.module.js';
import { configureApp } from './../src/app.setup.js';
import { ROOM_CODE_PATTERN } from './../src/rooms/rooms.constants.js';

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
  players: { userId: string; nickname: string; teamNo: number | null }[];
}

// REST routes of rooms: create, look up, join, leave, and the user's room.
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

  /** A room created by the player, its code. */
  const createRoom = async (player: Player) =>
    ((await api(player).create(settings()).expect(201)).body as RoomBody).code;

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
    passwordHash = await hasher.hash(PASSWORD);

    await dataSource.query(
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
    await dataSource.query('TRUNCATE "users" CASCADE');
    alice = await insertPlayer('Alice');
    bob = await insertPlayer('Bob');
    carol = await insertPlayer('Carol');
  });

  afterAll(async () => {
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
        players: [
          { userId: alice.id, nickname: 'Alice', teamNo: null, joinedAt: expect.any(String) },
        ],
      });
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
    });

    it('changes nothing for a player of the room', async () => {
      const code = await createRoom(alice);
      await api(bob).join(code).expect(200);

      const { body } = await api(bob).join(code).expect(200);

      expect((body as RoomBody).players.map((player) => player.nickname)).toEqual(['Alice', 'Bob']);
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
      expect(body).toMatchObject({ hostId: alice.id, players: [{ nickname: 'Alice' }] });
      await api(bob).myRoom().expect(204);
    });

    it('passes the host to the player who joined first', async () => {
      const code = await createRoom(alice);
      await api(bob).join(code).expect(200);
      await api(carol).join(code).expect(200);

      await api(alice).leave(code).expect(204);

      const { body } = await api(carol).get(code).expect(200);
      expect(body).toMatchObject({ hostId: bob.id });
      expect((body as RoomBody).players.map((player) => player.nickname)).toEqual(['Bob', 'Carol']);
    });

    it('closes the room when the last player leaves; its code stays taken', async () => {
      const code = await createRoom(alice);

      await api(alice).leave(code).expect(204);

      expect(await roomRow(code)).toMatchObject({ status: 'closed', closedAt: expect.any(Date) });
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
});
