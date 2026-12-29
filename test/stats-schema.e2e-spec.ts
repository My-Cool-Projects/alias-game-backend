import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { getDataSourceToken } from '@nestjs/typeorm';

import { DataSource, QueryFailedError } from 'typeorm';

import { AppModule } from './../src/app.module.js';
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

// The rules the players' statistics keep themselves, on the schema the
// migrations produce. PostgreSQL and Redis come from Testcontainers.
describe('Stats schema (e2e)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let alice: string;
  let gameId: string;

  const insertUser = async (nickname: string) => {
    const [{ id }] = (await dataSource.query(
      `INSERT INTO "users" ("email", "nickname", "nicknameNorm", "dataConsentAt")
       VALUES ($1, $2::varchar, lower($2::varchar), now()) RETURNING "id"`,
      [`${nickname.toLowerCase()}@example.com`, nickname],
    )) as [{ id: string }];
    return id;
  };

  const insertStats = (values: Record<string, number | string> = {}) => {
    const row = { userId: alice, ...values };
    const columns = Object.keys(row);
    return dataSource.query(
      `INSERT INTO "user_stats" (${columns.map((column) => `"${column}"`).join(', ')})
       VALUES (${columns.map((_, index) => `$${index + 1}`).join(', ')})`,
      Object.values(row),
    );
  };

  const violation = async (action: Promise<unknown>) => {
    const error = await action.then(
      () => undefined,
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(QueryFailedError);
    return (error as QueryFailedError & { driverError: { constraint?: string } }).driverError;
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
      'TRUNCATE "rooms", "words", "theme_translations", "themes" RESTART IDENTITY CASCADE',
    );
    await cleanUp(dataSource, 'TRUNCATE "users" CASCADE');
    alice = await insertUser('Alice');
    const [{ id: themeId }] = (await dataSource.query(
      `INSERT INTO "themes" ("code") VALUES ('animals') RETURNING "id"`,
    )) as [{ id: number }];
    const [{ id: roomId }] = (await dataSource.query(
      `INSERT INTO "rooms" ("code", "ownerId", "language", "themeId", "roundSeconds", "rules")
       VALUES ('K7P2QX9M', $1, 'en', $2, 60, $3) RETURNING "id"`,
      [alice, themeId, RULES],
    )) as [{ id: string }];
    [{ id: gameId }] = (await dataSource.query(
      `INSERT INTO "games" ("roomId") VALUES ($1) RETURNING "id"`,
      [roomId],
    )) as [{ id: string }];
  });

  afterAll(async () => {
    await app.close();
  });

  it('starts a player at zero, and dates the last change', async () => {
    await insertStats();

    const [row] = (await dataSource.query('SELECT * FROM "user_stats"')) as [
      Record<string, unknown>,
    ];
    expect(row).toMatchObject({
      userId: alice,
      games: 0,
      wins: 0,
      draws: 0,
      losses: 0,
      wordsGuessed: 0,
      wordsExplained: 0,
      wordsSkipped: 0,
    });
    expect(row.updatedAt).toBeInstanceOf(Date);
  });

  it('counts a game as a win, a draw or a loss', async () => {
    await insertStats({ games: 3, wins: 1, draws: 1, losses: 1 });

    await dataSource.query('DELETE FROM "user_stats"');
    expect((await violation(insertStats({ games: 2, wins: 1 }))).constraint).toBe(
      'userStatsGamesCheck',
    );
  });

  it('never goes below zero', async () => {
    for (const column of ['wins', 'wordsGuessed', 'wordsExplained', 'wordsSkipped']) {
      const games = column === 'wins' ? -1 : 0;
      expect((await violation(insertStats({ games, [column]: -1 }))).constraint).toBe(
        'userStatsNotNegativeCheck',
      );
    }
  });

  it('keeps one row per player, and goes with the player', async () => {
    // Bob owns no room: only his statistics refer to him.
    const bob = await insertUser('Bob');
    await insertStats({ userId: bob });

    expect((await violation(insertStats({ userId: bob }))).constraint).toBe('userStatsPk');
    await dataSource.query('DELETE FROM "users" WHERE "id" = $1', [bob]);
    expect(await dataSource.query('SELECT * FROM "user_stats"')).toEqual([]);
  });

  it('marks only a game with a result as recorded', async () => {
    const mark = () =>
      dataSource.query(`UPDATE "games" SET "statsRecordedAt" = now() WHERE "id" = $1`, [gameId]);

    expect((await violation(mark())).constraint).toBe('gamesStatsRecordedAtCheck');
    await dataSource.query(
      `UPDATE "games" SET "status" = 'aborted', "finishedAt" = now() WHERE "id" = $1`,
      [gameId],
    );
    expect((await violation(mark())).constraint).toBe('gamesStatsRecordedAtCheck');
    await dataSource.query(`UPDATE "games" SET "status" = 'finished' WHERE "id" = $1`, [gameId]);
    await mark();
  });
});
