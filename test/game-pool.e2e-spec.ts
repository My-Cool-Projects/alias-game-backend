import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { getDataSourceToken } from '@nestjs/typeorm';

import type { Redis } from 'ioredis';
import { DataSource } from 'typeorm';

import { AppModule } from './../src/app.module.js';
import { REDIS_CLIENT } from './../src/redis/redis.module.js';
import { GamePoolService } from './../src/words/game-pool.service.js';
import type { PoolSource } from './../src/words/words.types.js';
import { cleanUp } from './support/database.js';

const ROOM = '7a1d2c3e-0000-4000-8000-000000000001';
const OTHER_ROOM = '7a1d2c3e-0000-4000-8000-000000000002';

// The word pool of a game, on the schema the migrations produce and a real
// Redis. PostgreSQL and Redis come from Testcontainers.
describe('Game word pool (e2e)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let redis: Redis;
  let pool: GamePoolService;
  let animals: number;
  let source: PoolSource;

  const addWord = async (
    text: string,
    options: { themeId?: number; language?: string; addedAt?: string; retiredAt?: string } = {},
  ) => {
    await dataSource.query(
      `INSERT INTO "words" ("themeId", "language", "text", "textNorm", "addedAt", "retiredAt")
       VALUES ($1, $2, $3::varchar, lower($3::varchar), $4, $5)`,
      [
        options.themeId ?? animals,
        options.language ?? 'en',
        text,
        options.addedAt ?? '2026-01-01T00:00:00Z',
        options.retiredAt ?? null,
      ],
    );
  };

  const drawAll = async (roomId = ROOM) => {
    const texts: string[] = [];
    for (let word = await pool.draw(roomId); word; word = await pool.draw(roomId)) {
      texts.push(word.text);
    }
    return texts;
  };

  beforeAll(async () => {
    const moduleFixture = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleFixture.createNestApplication();
    await app.init();
    dataSource = app.get<DataSource>(getDataSourceToken());
    redis = app.get<Redis>(REDIS_CLIENT);
    pool = app.get(GamePoolService);
  });

  beforeEach(async () => {
    await cleanUp(
      dataSource,
      'TRUNCATE "words", "theme_translations", "themes" RESTART IDENTITY CASCADE',
    );
    [{ id: animals }] = (await dataSource.query(
      `INSERT INTO "themes" ("code") VALUES ('animals') RETURNING "id"`,
    )) as [{ id: number }];
    source = { language: 'en', themeId: animals, asOf: new Date('2026-06-01T00:00:00Z') };
    await redis.del(`game:${ROOM}:pool`, `game:${OTHER_ROOM}:pool`);
  });

  afterAll(async () => {
    await redis.del(`game:${ROOM}:pool`, `game:${OTHER_ROOM}:pool`);
    await app.close();
  });

  it('holds the words of the dictionary version of the room, each once', async () => {
    await addWord('cat');
    await addWord('Ice Cream');
    await addWord('emu', { retiredAt: '2026-07-01T00:00:00Z' }); // retired after: still played
    await addWord('dodo', { retiredAt: '2026-03-01T00:00:00Z' }); // retired before
    await addWord('yak', { addedAt: '2026-07-01T00:00:00Z' }); // added after
    // At the very moment the room was created: added counts, retired too.
    await addWord('owl', { addedAt: '2026-06-01T00:00:00Z' });
    await addWord('moa', { retiredAt: '2026-06-01T00:00:00Z' });
    await addWord('кот', { language: 'ru' });
    const [{ id: food }] = (await dataSource.query(
      `INSERT INTO "themes" ("code") VALUES ('food') RETURNING "id"`,
    )) as [{ id: number }];
    await addWord('apple', { themeId: food });

    expect(await pool.fill(ROOM, source)).toBe(4);
    expect(await pool.size(ROOM)).toBe(4);

    const first = await pool.draw(ROOM);
    expect(first).toEqual({
      id: expect.any(Number),
      text: expect.any(String),
      textNorm: first!.text.toLowerCase(),
    });
    expect([first!.text, ...(await drawAll())].toSorted()).toEqual([
      'Ice Cream',
      'cat',
      'emu',
      'owl',
    ]);
    expect(await pool.draw(ROOM)).toBeNull();
  });

  it('stores the words under the redis key the technical spec names', async () => {
    await addWord('cat');

    await pool.fill(ROOM, source);

    expect(await redis.lrange(`game:${ROOM}:pool`, 0, -1)).toEqual([
      JSON.stringify({ id: 1, text: 'cat', textNorm: 'cat' }),
    ]);
  });

  it('gives a put back word only after every other word', async () => {
    for (const text of ['ant', 'bee', 'cat', 'dog']) await addWord(text);
    await pool.fill(ROOM, source);

    const skipped = (await pool.draw(ROOM))!;
    await pool.putBack(ROOM, skipped);
    const rest = await drawAll();

    expect(rest).toHaveLength(4);
    expect(rest.at(-1)).toBe(skipped.text);
  });

  it('shuffles the words', async () => {
    const texts = Array.from(
      { length: 30 },
      (_, index) =>
        `word ${String.fromCharCode(97 + (index % 26))}${'z'.repeat(Math.floor(index / 26))}`,
    );
    for (const text of texts) await addWord(text);

    const orders = new Set<string>();
    for (let run = 0; run < 3; run++) {
      await pool.fill(ROOM, source);
      orders.add((await drawAll()).join());
    }

    // 30! orders: three runs in the dictionary's order, or twice the same one, mean no shuffle.
    expect(orders.size).toBe(3);
    expect(orders.has(texts.join())).toBe(false);
  });

  it('replaces the pool of an earlier game, and keeps rooms apart', async () => {
    await addWord('cat');
    await addWord('dog');
    await pool.fill(ROOM, source);
    await pool.fill(OTHER_ROOM, source);
    await pool.draw(ROOM);

    expect(await pool.fill(ROOM, source)).toBe(2);
    expect(await pool.size(ROOM)).toBe(2);
    expect(await pool.size(OTHER_ROOM)).toBe(2);
  });

  it('is empty for a theme without words, also over an earlier pool', async () => {
    await addWord('cat');
    await pool.fill(ROOM, source);

    expect(await pool.fill(ROOM, { ...source, language: 'uk' })).toBe(0);
    expect(await pool.draw(ROOM)).toBeNull();
  });

  it('is cleared when the game ends', async () => {
    await addWord('cat');
    await pool.fill(ROOM, source);

    await pool.clear(ROOM);

    expect(await redis.exists(`game:${ROOM}:pool`)).toBe(0);
  });

  it('fills a large theme', async () => {
    const words = Array.from({ length: 2500 }, (_, index) => `w${index}`);
    await dataSource.query(
      `INSERT INTO "words" ("themeId", "language", "text", "textNorm", "addedAt")
       SELECT $1, 'en', t, t, '2026-01-01T00:00:00Z' FROM unnest($2::varchar[]) AS t`,
      [animals, words],
    );

    expect(await pool.fill(ROOM, source)).toBe(2500);
    expect(new Set(await drawAll()).size).toBe(2500);
  });
});
