import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * A skipped word goes back to the deck and may come up again in the same
 * round once the other words are out (game rules: skipped words return to
 * the deck), so a round may list a word more than once. The unique index
 * gives way to a plain one on the round, which its words are read by.
 */
export class AllowReshownRoundWords1798559524411 implements MigrationInterface {
  name = 'AllowReshownRoundWords1798559524411';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX "public"."roundWordsWordUq"`);
    await queryRunner.query(`CREATE INDEX "roundWordsRoundIdx" ON "round_words"  ("roundId") `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX "public"."roundWordsRoundIdx"`);
    await queryRunner.query(
      `CREATE UNIQUE INDEX "roundWordsWordUq" ON "round_words" USING btree ("roundId", "wordId") `,
    );
  }
}
