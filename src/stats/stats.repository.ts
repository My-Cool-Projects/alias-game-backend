import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';

import { DataSource, Repository } from 'typeorm';

import type { PlayerStats } from './stats.types.js';
import { UserStats } from './user-stats.entity.js';

/**
 * Adds a game to its players' statistics. Who won comes from the game; the
 * words from its rounds: guessed by the player, guessed while they explained,
 * skipped while they explained. A player who left the game and did not come
 * back gets no game, win, draw or loss, but keeps their words (decisions of
 * 29.12.2026). In the players' id order, so that two games recorded at once
 * lock shared rows in the same order.
 */
const ADD_GAME = `
WITH "words" AS (
  SELECT w."guessedBy", r."explainerId", w."result"
  FROM "round_words" w JOIN "rounds" r ON r."id" = w."roundId"
  WHERE r."gameId" = $1
)
INSERT INTO "user_stats" ("userId", "games", "wins", "draws", "losses",
  "wordsGuessed", "wordsExplained", "wordsSkipped")
SELECT p."userId",
  (p."leftAt" IS NULL)::int,
  (p."leftAt" IS NULL AND g."winnerTeam" IS NOT DISTINCT FROM p."teamNo")::int,
  (p."leftAt" IS NULL AND g."winnerTeam" IS NULL)::int,
  (p."leftAt" IS NULL AND g."winnerTeam" IS DISTINCT FROM p."teamNo"
    AND g."winnerTeam" IS NOT NULL)::int,
  (SELECT count(*) FROM "words" WHERE "words"."guessedBy" = p."userId")::int,
  (SELECT count(*) FROM "words"
    WHERE "words"."explainerId" = p."userId" AND "words"."result" = 'guessed')::int,
  (SELECT count(*) FROM "words"
    WHERE "words"."explainerId" = p."userId" AND "words"."result" = 'skipped')::int
FROM "game_players" p JOIN "games" g ON g."id" = p."gameId"
WHERE p."gameId" = $1
ORDER BY p."userId"
ON CONFLICT ("userId") DO UPDATE SET
  "games" = "user_stats"."games" + EXCLUDED."games",
  "wins" = "user_stats"."wins" + EXCLUDED."wins",
  "draws" = "user_stats"."draws" + EXCLUDED."draws",
  "losses" = "user_stats"."losses" + EXCLUDED."losses",
  "wordsGuessed" = "user_stats"."wordsGuessed" + EXCLUDED."wordsGuessed",
  "wordsExplained" = "user_stats"."wordsExplained" + EXCLUDED."wordsExplained",
  "wordsSkipped" = "user_stats"."wordsSkipped" + EXCLUDED."wordsSkipped",
  "updatedAt" = now()`;

@Injectable()
export class StatsRepository {
  constructor(
    private readonly dataSource: DataSource,
    @InjectRepository(UserStats) private readonly stats: Repository<UserStats>,
  ) {}

  /** The finished games whose statistics are still to be recorded, oldest first. */
  async findUnrecordedGameIds(): Promise<string[]> {
    const rows = (await this.dataSource.query(
      `SELECT "id" FROM "games"
       WHERE "status" = 'finished' AND "statsRecordedAt" IS NULL
       ORDER BY "finishedAt"`,
    )) as { id: string }[];
    return rows.map(({ id }) => id);
  }

  /**
   * Marks the finished game recorded and adds it to its players' statistics,
   * in one transaction; false when it was recorded already or has no result.
   * The mark locks the game's row: a second recording at once waits, then
   * finds it marked.
   */
  async record(gameId: string): Promise<boolean> {
    return await this.dataSource.transaction(async (manager) => {
      const [marked] = (await manager.query(
        `UPDATE "games" SET "statsRecordedAt" = now()
         WHERE "id" = $1 AND "status" = 'finished' AND "statsRecordedAt" IS NULL
         RETURNING "id"`,
        [gameId],
      )) as [{ id: string }[], number];
      if (marked.length === 0) return false;
      await manager.query(ADD_GAME, [gameId]);
      return true;
    });
  }

  async findByUser(userId: string): Promise<PlayerStats | null> {
    return await this.stats.findOne({
      where: { userId },
      select: {
        userId: true,
        games: true,
        wins: true,
        draws: true,
        losses: true,
        wordsGuessed: true,
        wordsExplained: true,
        wordsSkipped: true,
      },
    });
  }
}
