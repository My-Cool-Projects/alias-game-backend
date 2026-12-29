import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The players' own statistics (game rules, section 11): games, wins, draws
 * and losses, and the words each guessed, explained and skipped. A finished
 * game is marked once its players' statistics are recorded, so a retried
 * recording counts it once; the index finds the games still to record.
 */
export class AddUserStats1798556297365 implements MigrationInterface {
  name = 'AddUserStats1798556297365';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "user_stats" ("userId" uuid NOT NULL, "games" integer NOT NULL DEFAULT '0', "wins" integer NOT NULL DEFAULT '0', "draws" integer NOT NULL DEFAULT '0', "losses" integer NOT NULL DEFAULT '0', "wordsGuessed" integer NOT NULL DEFAULT '0', "wordsExplained" integer NOT NULL DEFAULT '0', "wordsSkipped" integer NOT NULL DEFAULT '0', "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "userStatsNotNegativeCheck" CHECK ("wins" >= 0 AND "draws" >= 0 AND "losses" >= 0 AND "wordsGuessed" >= 0 AND "wordsExplained" >= 0 AND "wordsSkipped" >= 0), CONSTRAINT "userStatsGamesCheck" CHECK ("games" = "wins" + "draws" + "losses"), CONSTRAINT "userStatsPk" PRIMARY KEY ("userId"))`,
    );
    await queryRunner.query(`ALTER TABLE "games" ADD "statsRecordedAt" TIMESTAMP WITH TIME ZONE`);
    await queryRunner.query(
      `CREATE INDEX "gamesStatsPendingIdx" ON "games"  ("finishedAt") WHERE "status" = 'finished' AND "statsRecordedAt" IS NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "games" ADD CONSTRAINT "gamesStatsRecordedAtCheck" CHECK ("statsRecordedAt" IS NULL OR "status" = 'finished')`,
    );
    await queryRunner.query(
      `ALTER TABLE "user_stats" ADD CONSTRAINT "userStatsUserFk" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "user_stats" DROP CONSTRAINT "userStatsUserFk"`);
    await queryRunner.query(`ALTER TABLE "games" DROP CONSTRAINT "gamesStatsRecordedAtCheck"`);
    await queryRunner.query(`DROP INDEX "public"."gamesStatsPendingIdx"`);
    await queryRunner.query(`ALTER TABLE "games" DROP COLUMN "statsRecordedAt"`);
    await queryRunner.query(`DROP TABLE "user_stats"`);
  }
}
