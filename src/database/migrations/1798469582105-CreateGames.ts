import { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateGames1798469582105 implements MigrationInterface {
  name = 'CreateGames1798469582105';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "games" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "roomId" uuid NOT NULL, "status" character varying(10) NOT NULL DEFAULT 'active', "winnerTeam" smallint, "version" integer NOT NULL DEFAULT '0', "startedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "finishedAt" TIMESTAMP WITH TIME ZONE, CONSTRAINT "gamesFinishedAtCheck" CHECK (("status" IN ('finished', 'aborted')) = ("finishedAt" IS NOT NULL)), CONSTRAINT "gamesVersionCheck" CHECK ("version" >= 0), CONSTRAINT "gamesWinnerTeamCheck" CHECK ("winnerTeam" IN (1, 2)), CONSTRAINT "gamesStatusCheck" CHECK ("status" IN ('active', 'paused', 'finished', 'aborted')), CONSTRAINT "gamesPk" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "gamesOneRunningUq" ON "games"  ("roomId") WHERE "status" IN ('active', 'paused')`,
    );
    await queryRunner.query(
      `CREATE TABLE "game_teams" ("gameId" uuid NOT NULL, "teamNo" smallint NOT NULL, "score" integer NOT NULL DEFAULT '0', CONSTRAINT "gameTeamsScoreCheck" CHECK ("score" >= 0), CONSTRAINT "gameTeamsTeamNoCheck" CHECK ("teamNo" IN (1, 2)), CONSTRAINT "gameTeamsPk" PRIMARY KEY ("gameId", "teamNo"))`,
    );
    await queryRunner.query(
      `CREATE TABLE "game_players" ("gameId" uuid NOT NULL, "userId" uuid NOT NULL, "teamNo" smallint NOT NULL, "leftAt" TIMESTAMP WITH TIME ZONE, CONSTRAINT "gamePlayersPk" PRIMARY KEY ("gameId", "userId"))`,
    );
    await queryRunner.query(`CREATE INDEX "gamePlayersUserIdx" ON "game_players"  ("userId") `);
    await queryRunner.query(
      `CREATE TABLE "rounds" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "gameId" uuid NOT NULL, "number" smallint NOT NULL, "explainerId" uuid NOT NULL, "status" character varying(10) NOT NULL DEFAULT 'active', "skipsUsed" smallint NOT NULL DEFAULT '0', "streak" smallint NOT NULL DEFAULT '0', "startedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "endsAt" TIMESTAMP WITH TIME ZONE, "remainingMs" integer, "finishedAt" TIMESTAMP WITH TIME ZONE, CONSTRAINT "roundsRemainingMsCheck" CHECK ("remainingMs" >= 0), CONSTRAINT "roundsStreakCheck" CHECK ("streak" >= 0), CONSTRAINT "roundsSkipsUsedCheck" CHECK ("skipsUsed" >= 0), CONSTRAINT "roundsNumberCheck" CHECK ("number" > 0), CONSTRAINT "roundsStatusCheck" CHECK ("status" IN ('active', 'paused', 'finished', 'aborted')), CONSTRAINT "roundsPk" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "roundsOneOpenUq" ON "rounds"  ("gameId") WHERE "status" IN ('active', 'paused')`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "roundsNumberUq" ON "rounds"  ("gameId", "number") `,
    );
    await queryRunner.query(
      `CREATE TABLE "round_words" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "roundId" uuid NOT NULL, "wordId" integer NOT NULL, "result" character varying(10) NOT NULL DEFAULT 'pending', "guessedBy" uuid, "shownAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "resolvedAt" TIMESTAMP WITH TIME ZONE, CONSTRAINT "roundWordsGuessedByCheck" CHECK (("guessedBy" IS NOT NULL) = ("result" = 'guessed')), CONSTRAINT "roundWordsResolvedAtCheck" CHECK (("result" = 'pending') = ("resolvedAt" IS NULL)), CONSTRAINT "roundWordsResultCheck" CHECK ("result" IN ('pending', 'guessed', 'skipped', 'expired')), CONSTRAINT "roundWordsPk" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "roundWordsOnePendingUq" ON "round_words"  ("roundId") WHERE "result" = 'pending'`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "roundWordsWordUq" ON "round_words"  ("roundId", "wordId") `,
    );
    await queryRunner.query(
      `CREATE TABLE "score_events" ("id" bigint GENERATED ALWAYS AS IDENTITY NOT NULL, "gameId" uuid NOT NULL, "teamNo" smallint NOT NULL, "roundId" uuid NOT NULL, "roundWordId" uuid, "reason" character varying(20) NOT NULL, "delta" smallint NOT NULL, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "scoreEventsReasonCheck" CHECK ("reason" IN ('guessed', 'skip', 'streakBonus', 'penalty')), CONSTRAINT "scoreEventsPk" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "scoreEventsWordReasonUq" ON "score_events"  ("roundWordId", "reason") `,
    );
    await queryRunner.query(`CREATE INDEX "scoreEventsRoundIdx" ON "score_events"  ("roundId") `);
    await queryRunner.query(`CREATE INDEX "scoreEventsGameIdx" ON "score_events"  ("gameId") `);
    await queryRunner.query(
      `ALTER TABLE "games" ADD CONSTRAINT "gamesRoomFk" FOREIGN KEY ("roomId") REFERENCES "rooms"("id") ON DELETE NO ACTION ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "game_teams" ADD CONSTRAINT "gameTeamsGameFk" FOREIGN KEY ("gameId") REFERENCES "games"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "game_players" ADD CONSTRAINT "gamePlayersUserFk" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE NO ACTION ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "game_players" ADD CONSTRAINT "gamePlayersTeamFk" FOREIGN KEY ("gameId", "teamNo") REFERENCES "game_teams"("gameId","teamNo") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "rounds" ADD CONSTRAINT "roundsGameFk" FOREIGN KEY ("gameId") REFERENCES "games"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "rounds" ADD CONSTRAINT "roundsExplainerFk" FOREIGN KEY ("gameId", "explainerId") REFERENCES "game_players"("gameId","userId") ON DELETE NO ACTION ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "round_words" ADD CONSTRAINT "roundWordsRoundFk" FOREIGN KEY ("roundId") REFERENCES "rounds"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "round_words" ADD CONSTRAINT "roundWordsWordFk" FOREIGN KEY ("wordId") REFERENCES "words"("id") ON DELETE NO ACTION ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "round_words" ADD CONSTRAINT "roundWordsGuessedByFk" FOREIGN KEY ("guessedBy") REFERENCES "users"("id") ON DELETE NO ACTION ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "score_events" ADD CONSTRAINT "scoreEventsTeamFk" FOREIGN KEY ("gameId", "teamNo") REFERENCES "game_teams"("gameId","teamNo") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "score_events" ADD CONSTRAINT "scoreEventsRoundFk" FOREIGN KEY ("roundId") REFERENCES "rounds"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "score_events" ADD CONSTRAINT "scoreEventsRoundWordFk" FOREIGN KEY ("roundWordId") REFERENCES "round_words"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "score_events" DROP CONSTRAINT "scoreEventsRoundWordFk"`);
    await queryRunner.query(`ALTER TABLE "score_events" DROP CONSTRAINT "scoreEventsRoundFk"`);
    await queryRunner.query(`ALTER TABLE "score_events" DROP CONSTRAINT "scoreEventsTeamFk"`);
    await queryRunner.query(`ALTER TABLE "round_words" DROP CONSTRAINT "roundWordsGuessedByFk"`);
    await queryRunner.query(`ALTER TABLE "round_words" DROP CONSTRAINT "roundWordsWordFk"`);
    await queryRunner.query(`ALTER TABLE "round_words" DROP CONSTRAINT "roundWordsRoundFk"`);
    await queryRunner.query(`ALTER TABLE "rounds" DROP CONSTRAINT "roundsExplainerFk"`);
    await queryRunner.query(`ALTER TABLE "rounds" DROP CONSTRAINT "roundsGameFk"`);
    await queryRunner.query(`ALTER TABLE "game_players" DROP CONSTRAINT "gamePlayersTeamFk"`);
    await queryRunner.query(`ALTER TABLE "game_players" DROP CONSTRAINT "gamePlayersUserFk"`);
    await queryRunner.query(`ALTER TABLE "game_teams" DROP CONSTRAINT "gameTeamsGameFk"`);
    await queryRunner.query(`ALTER TABLE "games" DROP CONSTRAINT "gamesRoomFk"`);
    await queryRunner.query(`DROP INDEX "public"."scoreEventsGameIdx"`);
    await queryRunner.query(`DROP INDEX "public"."scoreEventsRoundIdx"`);
    await queryRunner.query(`DROP INDEX "public"."scoreEventsWordReasonUq"`);
    await queryRunner.query(`DROP TABLE "score_events"`);
    await queryRunner.query(`DROP INDEX "public"."roundWordsWordUq"`);
    await queryRunner.query(`DROP INDEX "public"."roundWordsOnePendingUq"`);
    await queryRunner.query(`DROP TABLE "round_words"`);
    await queryRunner.query(`DROP INDEX "public"."roundsNumberUq"`);
    await queryRunner.query(`DROP INDEX "public"."roundsOneOpenUq"`);
    await queryRunner.query(`DROP TABLE "rounds"`);
    await queryRunner.query(`DROP INDEX "public"."gamePlayersUserIdx"`);
    await queryRunner.query(`DROP TABLE "game_players"`);
    await queryRunner.query(`DROP TABLE "game_teams"`);
    await queryRunner.query(`DROP INDEX "public"."gamesOneRunningUq"`);
    await queryRunner.query(`DROP TABLE "games"`);
  }
}
