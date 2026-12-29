import { randomUUID } from 'node:crypto';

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

// The rules the chat's table keeps itself, on the schema the migrations
// produce. PostgreSQL and Redis come from Testcontainers.
describe('Chat schema (e2e)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let roomId: string;
  let roundId: string;
  let alice: string;
  let bob: string;

  /** Inserts a row with the given values and returns the ones it asks for. */
  const insert = async <T = Record<string, unknown>>(
    table: string,
    row: Record<string, unknown>,
    returning = '"id"',
  ): Promise<T> => {
    const columns = Object.keys(row);
    const [inserted] = (await dataSource.query(
      `INSERT INTO "${table}" (${columns.map((column) => `"${column}"`).join(', ')})
       VALUES (${columns.map((_, index) => `$${index + 1}`).join(', ')}) RETURNING ${returning}`,
      Object.values(row),
    )) as [T];
    return inserted;
  };

  const insertUser = async (nickname: string) =>
    (
      await insert<{ id: string }>('users', {
        email: `${nickname.toLowerCase()}@example.com`,
        nickname,
        nicknameNorm: nickname.toLowerCase(),
        dataConsentAt: new Date(),
      })
    ).id;

  /** A message by Alice in the room; the values given replace the defaults. */
  const insertMessage = (values: Record<string, unknown> = {}) =>
    insert<{ id: string }>('messages', {
      roomId,
      userId: alice,
      clientId: randomUUID(),
      kind: 'lobby',
      body: 'hello',
      ...values,
    });

  const violation = async (action: Promise<unknown>) => {
    const error = await action.then(
      () => undefined,
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(QueryFailedError);
    return (error as QueryFailedError & { driverError: { constraint?: string; code?: string } })
      .driverError;
  };

  const countMessages = async () =>
    Number(
      (
        (await dataSource.query('SELECT count(*) AS "count" FROM "messages"')) as [
          { count: string },
        ]
      )[0].count,
    );

  beforeAll(async () => {
    const moduleFixture = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleFixture.createNestApplication();
    await app.init();
    dataSource = app.get<DataSource>(getDataSourceToken());
  });

  beforeEach(async () => {
    await cleanUp(
      dataSource,
      'TRUNCATE "messages", "room_players", "rooms", "words", "theme_translations", "themes" RESTART IDENTITY CASCADE',
    );
    await cleanUp(dataSource, 'TRUNCATE "users" CASCADE');
    alice = await insertUser('Alice');
    bob = await insertUser('Bob');
    const { id: themeId } = await insert<{ id: number }>('themes', { code: 'animals' });
    ({ id: roomId } = await insert<{ id: string }>('rooms', {
      code: 'K7P2QX9M',
      ownerId: alice,
      language: 'en',
      themeId,
      roundSeconds: 60,
      rules: RULES,
    }));
    const { id: gameId } = await insert<{ id: string }>('games', { roomId });
    await dataSource.query(
      `INSERT INTO "game_teams" ("gameId", "teamNo") VALUES ($1, 1), ($1, 2)`,
      [gameId],
    );
    await dataSource.query(
      `INSERT INTO "game_players" ("gameId", "userId", "teamNo") VALUES ($1, $2, 1), ($1, $3, 1)`,
      [gameId, alice, bob],
    );
    ({ id: roundId } = await insert<{ id: string }>('rounds', {
      gameId,
      number: 1,
      explainerId: alice,
    }));
  });

  afterAll(async () => {
    await app.close();
  });

  it('numbers messages in the order they are stored, and dates them', async () => {
    const first = await insertMessage();
    const second = await insertMessage({ roundId, kind: 'explanation', body: 'a pet' });

    expect(BigInt(second.id)).toBeGreaterThan(BigInt(first.id));
    const [row] = (await dataSource.query('SELECT * FROM "messages" WHERE "id" = $1', [
      second.id,
    ])) as [Record<string, unknown>];
    expect(row).toMatchObject({ roomId, roundId, userId: alice, kind: 'explanation' });
    expect(row.createdAt).toBeInstanceOf(Date);
  });

  it('never takes an id from the client', async () => {
    const error = await violation(insertMessage({ id: 1 }));

    expect(error.code).toBe('428C9');
  });

  it('keeps out an unknown kind', async () => {
    const error = await violation(insertMessage({ kind: 'system' }));

    expect(error.constraint).toBe('messagesKindCheck');
  });

  it('takes answers of up to 64 characters, and hints of up to 1000', async () => {
    await insertMessage({ roundId, kind: 'answer', body: 'a'.repeat(64) });
    await insertMessage({ roundId, kind: 'explanation', body: 'a'.repeat(1000) });

    expect(
      (await violation(insertMessage({ roundId, kind: 'answer', body: 'a'.repeat(65) })))
        .constraint,
    ).toBe('messagesAnswerLengthCheck');
    expect((await violation(insertMessage({ body: 'a'.repeat(1001) }))).code).toBe('22001');
  });

  it("keeps one message per user's client id", async () => {
    const clientId = randomUUID();
    await insertMessage({ clientId });

    expect((await violation(insertMessage({ clientId }))).constraint).toBe('messagesClientUq');
    await insertMessage({ clientId, userId: bob });
    expect(await countMessages()).toBe(2);
  });

  it('goes with its room, and outlives its round', async () => {
    const { id } = await insertMessage({ roundId, kind: 'answer', body: 'cat' });

    await dataSource.query('DELETE FROM "rounds" WHERE "id" = $1', [roundId]);
    const [row] = (await dataSource.query('SELECT "roundId" FROM "messages" WHERE "id" = $1', [
      id,
    ])) as [{ roundId: string | null }];
    expect(row.roundId).toBeNull();

    await dataSource.query('DELETE FROM "games"');
    await dataSource.query('DELETE FROM "rooms" WHERE "id" = $1', [roomId]);
    expect(await countMessages()).toBe(0);
  });

  it('keeps a user who wrote messages', async () => {
    // Carol plays no game: only her message holds her.
    const carol = await insertUser('Carol');
    await insertMessage({ userId: carol });

    const error = await violation(dataSource.query('DELETE FROM "users" WHERE "id" = $1', [carol]));

    expect(error.constraint).toBe('messagesUserFk');
  });
});
