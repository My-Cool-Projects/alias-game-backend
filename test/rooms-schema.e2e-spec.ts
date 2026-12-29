import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { getDataSourceToken } from '@nestjs/typeorm';

import { DataSource, QueryFailedError } from 'typeorm';

import { AppModule } from './../src/app.module.js';
import { ThemesService } from './../src/words/themes.service.js';
import { themeHasWords } from './../src/words/words.errors.js';
import { cleanUp } from './support/database.js';

const RULES = {
  schemaVersion: 1,
  guessPoints: 1,
  skipPenalty: 1,
  violationPenalty: 1,
  skipLimit: 3,
  streakLength: 5,
  streakBonus: 1,
};

// The rules the room tables keep themselves, on the schema the migrations
// produce. PostgreSQL and Redis come from Testcontainers.
describe('Rooms schema (e2e)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let themeId: number;
  let alice: string;
  let bob: string;

  const insertUser = async (nickname: string) => {
    const [{ id }] = (await dataSource.query(
      `INSERT INTO "users" ("email", "nickname", "nicknameNorm", "dataConsentAt")
       VALUES ($1, $2::varchar, lower($2::varchar), now()) RETURNING "id"`,
      [`${nickname.toLowerCase()}@example.com`, nickname],
    )) as [{ id: string }];
    return id;
  };

  const insertRoom = async (values: Record<string, unknown> = {}) => {
    const row = {
      code: 'K7P2QX9M',
      ownerId: alice,
      language: 'en',
      themeId,
      roundSeconds: 60,
      rules: RULES,
      ...values,
    };
    const columns = Object.keys(row);
    const [{ id }] = (await dataSource.query(
      `INSERT INTO "rooms" (${columns.map((column) => `"${column}"`).join(', ')})
       VALUES (${columns.map((_, index) => `$${index + 1}`).join(', ')}) RETURNING "id"`,
      Object.values(row),
    )) as [{ id: string }];
    return id;
  };

  const join = async (roomId: string, userId: string, teamNo: number | null = null) =>
    await dataSource.query(
      'INSERT INTO "room_players" ("roomId", "userId", "teamNo") VALUES ($1, $2, $3)',
      [roomId, userId, teamNo],
    );

  const violation = async (action: Promise<unknown>) => {
    const error = await action.then(
      () => undefined,
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(QueryFailedError);
    return (error as QueryFailedError & { driverError: { constraint?: string } }).driverError
      .constraint;
  };

  beforeAll(async () => {
    const moduleFixture = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleFixture.createNestApplication();
    await app.init();
    dataSource = app.get<DataSource>(getDataSourceToken());
  });

  beforeEach(async () => {
    await cleanUp(
      dataSource,
      'TRUNCATE "room_players", "rooms", "words", "theme_translations", "themes" RESTART IDENTITY CASCADE',
    );
    await cleanUp(dataSource, 'TRUNCATE "users" CASCADE');
    [{ id: themeId }] = (await dataSource.query(
      `INSERT INTO "themes" ("code") VALUES ('animals') RETURNING "id"`,
    )) as [{ id: number }];
    alice = await insertUser('Alice');
    bob = await insertUser('Bob');
  });

  afterAll(async () => {
    await app.close();
  });

  it('creates a lobby with the defaults', async () => {
    const id = await insertRoom();

    const [room] = (await dataSource.query('SELECT * FROM "rooms" WHERE "id" = $1', [id])) as [
      Record<string, unknown>,
    ];
    expect(room).toMatchObject({
      status: 'lobby',
      targetScore: 30,
      rules: RULES,
      closedAt: null,
      emptySince: null,
      version: 0,
      createdAt: expect.any(Date),
    });
  });

  it('keeps room codes unique for good, also after the room is closed', async () => {
    const id = await insertRoom();
    await dataSource.query(
      `UPDATE "rooms" SET "status" = 'closed', "closedAt" = now() WHERE "id" = $1`,
      [id],
    );

    expect(await violation(insertRoom())).toBe('roomsCodeUq');
  });

  it.each([
    ['a lower-case code', { code: 'k7p2qx9m' }, 'roomsCodeCheck'],
    ['a code with O', { code: 'K7P2QX9O' }, 'roomsCodeCheck'],
    ['a code with 1', { code: 'K7P2QX91' }, 'roomsCodeCheck'],
    ['a code of 7 characters', { code: 'K7P2QX9' }, 'roomsCodeCheck'],
    ['another language', { language: 'de' }, 'roomsLanguageCheck'],
    ['a round of 45 seconds', { roundSeconds: 45 }, 'roomsRoundSecondsCheck'],
    ['a target score of 0', { targetScore: 0 }, 'roomsTargetScoreCheck'],
    ['rules that are not an object', { rules: JSON.stringify([1]) }, 'roomsRulesCheck'],
    ['another status', { status: 'paused' }, 'roomsStatusCheck'],
    ['a closed room without closedAt', { status: 'closed' }, 'roomsClosedAtCheck'],
    ['an open room with closedAt', { closedAt: new Date() }, 'roomsClosedAtCheck'],
    ['a negative version', { version: -1 }, 'roomsVersionCheck'],
    [
      'a playing room marked empty',
      { status: 'playing', emptySince: new Date() },
      'roomsEmptySinceCheck',
    ],
    [
      'a closed room marked empty',
      { status: 'closed', closedAt: new Date(), emptySince: new Date() },
      'roomsEmptySinceCheck',
    ],
  ])('refuses %s', async (_, values, constraint) => {
    expect(await violation(insertRoom(values))).toBe(constraint);
  });

  it('marks a lobby empty', async () => {
    await insertRoom({ emptySince: new Date() });
  });

  it('lets a player be in one room at a time, with or without a team', async () => {
    const first = await insertRoom();
    const second = await insertRoom({ code: 'ABCDEFGH', ownerId: bob });
    await join(first, alice);
    await join(first, bob, 2);

    expect(await violation(join(second, alice, 1))).toBe('roomPlayersUserUq');
    expect(await violation(join(second, bob, 3))).toBe('roomPlayersTeamNoCheck');
  });

  it('drops the players with their room', async () => {
    const id = await insertRoom();
    await join(id, alice, 1);

    await dataSource.getRepository('rooms').delete({ id });

    expect(await dataSource.query('SELECT 1 FROM "room_players"')).toEqual([]);
  });

  it('keeps the theme of a room: deleting it answers THEME_HAS_WORDS', async () => {
    await insertRoom();

    await expect(app.get(ThemesService).delete(themeId)).rejects.toThrow(themeHasWords().message);
  });
});
