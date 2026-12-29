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

// The rules the game tables keep themselves, on the schema the migrations
// produce. PostgreSQL and Redis come from Testcontainers.
describe('Game schema (e2e)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let roomId: string;
  let wordId: number;
  let otherWordId: number;
  let alice: string;
  let bob: string;
  let carol: string;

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

  /** A running game of the room with both teams, Alice and Bob in team 1, Carol in team 2. */
  const insertGame = async (values: Record<string, unknown> = {}) => {
    const { id } = await insert<{ id: string }>('games', { roomId, ...values });
    await dataSource.query(
      `INSERT INTO "game_teams" ("gameId", "teamNo") VALUES ($1, 1), ($1, 2)`,
      [id],
    );
    await dataSource.query(
      `INSERT INTO "game_players" ("gameId", "userId", "teamNo") VALUES ($1, $2, 1), ($1, $3, 1), ($1, $4, 2)`,
      [id, alice, bob, carol],
    );
    return id;
  };

  const insertRound = async (gameId: string, values: Record<string, unknown> = {}) =>
    (await insert<{ id: string }>('rounds', { gameId, number: 1, explainerId: alice, ...values }))
      .id;

  const showWord = async (roundId: string, values: Record<string, unknown> = {}) =>
    (await insert<{ id: string }>('round_words', { roundId, wordId, ...values })).id;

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
    alice = await insertUser('Alice');
    bob = await insertUser('Bob');
    carol = await insertUser('Carol');
    const { id: themeId } = await insert<{ id: number }>('themes', { code: 'animals' });
    ({ id: wordId } = await insert<{ id: number }>('words', {
      themeId,
      language: 'en',
      text: 'cat',
      textNorm: 'cat',
    }));
    ({ id: otherWordId } = await insert<{ id: number }>('words', {
      themeId,
      language: 'en',
      text: 'dog',
      textNorm: 'dog',
    }));
    ({ id: roomId } = await insert<{ id: string }>('rooms', {
      code: 'K7P2QX9M',
      ownerId: alice,
      language: 'en',
      themeId,
      roundSeconds: 60,
      rules: RULES,
    }));
  });

  afterAll(async () => {
    // Finished games left behind would be queued for the players' statistics
    // by the next file's app on its start, while that file cleans up.
    await cleanUp(dataSource, 'TRUNCATE "users" CASCADE');
    await app.close();
  });

  describe('games', () => {
    it('starts a running game at version 0, with teams at score 0', async () => {
      const id = await insertGame();

      const [game] = (await dataSource.query('SELECT * FROM "games" WHERE "id" = $1', [id])) as [
        Record<string, unknown>,
      ];
      expect(game).toMatchObject({
        status: 'active',
        winnerTeam: null,
        version: 0,
        pausedUntil: null,
        startedAt: expect.any(Date),
        finishedAt: null,
      });
      expect(
        await dataSource.query('SELECT "score" FROM "game_teams" WHERE "gameId" = $1', [id]),
      ).toEqual([{ score: 0 }, { score: 0 }]);
    });

    it('runs one game at a time per room; finished ones stay', async () => {
      const first = await insertGame();
      expect(await violation(insert('games', { roomId }))).toBe('gamesOneRunningUq');

      await dataSource.query(
        `UPDATE "games" SET "status" = 'finished', "finishedAt" = now() WHERE "id" = $1`,
        [first],
      );

      await insertGame();
    });

    it.each([
      ['another status', { status: 'ready' }, 'gamesStatusCheck'],
      ['a winner team 3', { winnerTeam: 3 }, 'gamesWinnerTeamCheck'],
      ['a negative version', { version: -1 }, 'gamesVersionCheck'],
      ['a finished game without finishedAt', { status: 'finished' }, 'gamesFinishedAtCheck'],
      ['a running game with finishedAt', { finishedAt: new Date() }, 'gamesFinishedAtCheck'],
      ['a paused game without pausedUntil', { status: 'paused' }, 'gamesPausedUntilCheck'],
      ['an active game with pausedUntil', { pausedUntil: new Date() }, 'gamesPausedUntilCheck'],
    ])('refuses %s', async (_, values, constraint) => {
      expect(await violation(insert('games', { roomId, ...values }))).toBe(constraint);
    });

    it('keeps a team score at 0 or more', async () => {
      const id = await insertGame();

      expect(
        await violation(
          dataSource.query(`UPDATE "game_teams" SET "score" = -1 WHERE "gameId" = $1`, [id]),
        ),
      ).toBe('gameTeamsScoreCheck');
    });

    it('puts a player only in a team of the game', async () => {
      const { id } = await insert<{ id: string }>('games', { roomId });
      await dataSource.query(`INSERT INTO "game_teams" ("gameId", "teamNo") VALUES ($1, 1)`, [id]);

      expect(
        await violation(insert('game_players', { gameId: id, userId: bob, teamNo: 2 }, '"gameId"')),
      ).toBe('gamePlayersTeamFk');
    });
  });

  describe('rounds', () => {
    it('creates a round ready, not started, with no skips and no streak', async () => {
      const id = await insertRound(await insertGame());

      const [round] = (await dataSource.query('SELECT * FROM "rounds" WHERE "id" = $1', [id])) as [
        Record<string, unknown>,
      ];
      expect(round).toMatchObject({
        status: 'ready',
        startedAt: null,
        skipsUsed: 0,
        streak: 0,
        endsAt: null,
        remainingMs: null,
        explainerAwayUntil: null,
        finishedAt: null,
      });
    });

    it('is explained by a player of its game', async () => {
      const gameId = await insertGame();
      const stranger = await insertUser('Dave');

      expect(await violation(insertRound(gameId, { explainerId: stranger }))).toBe(
        'roundsExplainerFk',
      );
    });

    it('keeps one open round per game and numbers rounds once', async () => {
      const gameId = await insertGame();
      const first = await insertRound(gameId);

      expect(await violation(insertRound(gameId, { number: 2, explainerId: carol }))).toBe(
        'roundsOneOpenUq',
      );
      await dataSource.query(
        `UPDATE "rounds" SET "status" = 'finished', "startedAt" = now(), "finishedAt" = now() WHERE "id" = $1`,
        [first],
      );
      expect(await violation(insertRound(gameId, { explainerId: carol }))).toBe('roundsNumberUq');
      await insertRound(gameId, { number: 2, explainerId: carol });
    });

    it.each([
      ['another status', { status: 'lobby', startedAt: new Date() }, 'roundsStatusCheck'],
      ['a ready round with a start', { startedAt: new Date() }, 'roundsStartedAtCheck'],
      ['a started round without one', { status: 'active' }, 'roundsStartedAtCheck'],
      ['number 0', { number: 0 }, 'roundsNumberCheck'],
      ['negative skips', { skipsUsed: -1 }, 'roundsSkipsUsedCheck'],
      ['a negative streak', { streak: -1 }, 'roundsStreakCheck'],
      [
        'negative time left',
        { status: 'paused', startedAt: new Date(), remainingMs: -1 },
        'roundsRemainingMsCheck',
      ],
      [
        'a paused round without time left',
        { status: 'paused', startedAt: new Date() },
        'roundsRemainingMsPausedCheck',
      ],
      [
        'an active round with time left',
        { status: 'active', startedAt: new Date(), remainingMs: 1000 },
        'roundsRemainingMsPausedCheck',
      ],
    ])('refuses %s', async (_, values, constraint) => {
      expect(await violation(insertRound(await insertGame(), values))).toBe(constraint);
    });

    it('starts a ready round, which stays the open one', async () => {
      const gameId = await insertGame();
      const id = await insertRound(gameId);

      await dataSource.query(
        `UPDATE "rounds" SET "status" = 'active', "startedAt" = now() WHERE "id" = $1`,
        [id],
      );

      expect(await violation(insertRound(gameId, { number: 2, explainerId: carol }))).toBe(
        'roundsOneOpenUq',
      );
    });

    it('allows more skips than 3: the limit is the room rules', async () => {
      await insertRound(await insertGame(), { skipsUsed: 5 });
    });
  });

  describe('round words', () => {
    it('shows one pending word at a time, each word once per round', async () => {
      const roundId = await insertRound(await insertGame());
      const first = await showWord(roundId);

      expect(await violation(showWord(roundId, { wordId: otherWordId }))).toBe(
        'roundWordsOnePendingUq',
      );
      await dataSource.query(
        `UPDATE "round_words" SET "result" = 'skipped', "resolvedAt" = now() WHERE "id" = $1`,
        [first],
      );
      expect(await violation(showWord(roundId))).toBe('roundWordsWordUq');
      await showWord(roundId, { wordId: otherWordId });
    });

    it.each([
      ['another result', { result: 'lost', resolvedAt: new Date() }, 'roundWordsResultCheck'],
      ['a resolved word without resolvedAt', { result: 'skipped' }, 'roundWordsResolvedAtCheck'],
      ['a pending word with resolvedAt', { resolvedAt: new Date() }, 'roundWordsResolvedAtCheck'],
      [
        'a guessed word without who guessed it',
        { result: 'guessed', resolvedAt: new Date() },
        'roundWordsGuessedByCheck',
      ],
    ])('refuses %s', async (_, values, constraint) => {
      expect(await violation(showWord(await insertRound(await insertGame()), values))).toBe(
        constraint,
      );
    });

    it('refuses a skipped word with a guesser', async () => {
      const roundId = await insertRound(await insertGame());

      expect(
        await violation(
          showWord(roundId, { result: 'skipped', resolvedAt: new Date(), guessedBy: bob }),
        ),
      ).toBe('roundWordsGuessedByCheck');
    });
  });

  describe('score events', () => {
    it('counts a word once per reason', async () => {
      const gameId = await insertGame();
      const roundId = await insertRound(gameId);
      const roundWordId = await showWord(roundId);
      const event = { gameId, teamNo: 1, roundId, roundWordId, delta: 1 };
      await insert('score_events', { ...event, reason: 'guessed' });

      expect(await violation(insert('score_events', { ...event, reason: 'guessed' }))).toBe(
        'scoreEventsWordReasonUq',
      );
      await insert('score_events', { ...event, reason: 'streakBonus' });
    });

    it('refuses another reason', async () => {
      const gameId = await insertGame();
      const roundId = await insertRound(gameId);

      expect(
        await violation(
          insert('score_events', { gameId, teamNo: 1, roundId, reason: 'gift', delta: 1 }),
        ),
      ).toBe('scoreEventsReasonCheck');
    });

    it('gives the id as a string: it is a bigint', async () => {
      const gameId = await insertGame();
      const roundId = await insertRound(gameId);

      const { id } = await insert<{ id: unknown }>('score_events', {
        gameId,
        teamNo: 1,
        roundId,
        reason: 'skip',
        delta: 0,
      });

      expect(id).toBe('1');
    });
  });

  it('drops the teams, players, rounds, words and score events with their game', async () => {
    const gameId = await insertGame();
    const roundId = await insertRound(gameId);
    const roundWordId = await showWord(roundId);
    await insert('score_events', {
      gameId,
      teamNo: 1,
      roundId,
      roundWordId,
      reason: 'guessed',
      delta: 1,
    });

    await dataSource.query('DELETE FROM "games" WHERE "id" = $1', [gameId]);

    for (const table of ['game_teams', 'game_players', 'rounds', 'round_words', 'score_events']) {
      expect(await dataSource.query(`SELECT 1 FROM "${table}"`)).toEqual([]);
    }
  });
});
