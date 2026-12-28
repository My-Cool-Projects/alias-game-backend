import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * A round is created `ready`, with its explainer picked, and starts when the
 * explainer says so: `startedAt` stays NULL until then.
 *
 * The status check and the open-round index changed their content but not
 * their names, which the schema builder does not compare: they are dropped
 * and created again here by hand.
 */
export class AddReadyRounds1798471219219 implements MigrationInterface {
  name = 'AddReadyRounds1798471219219';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "rounds" DROP CONSTRAINT "roundsStatusCheck"`);
    await queryRunner.query(
      `ALTER TABLE "rounds" ADD CONSTRAINT "roundsStatusCheck" CHECK ("status" IN ('ready', 'active', 'paused', 'finished', 'aborted'))`,
    );
    await queryRunner.query(`DROP INDEX "public"."roundsOneOpenUq"`);
    await queryRunner.query(
      `CREATE UNIQUE INDEX "roundsOneOpenUq" ON "rounds" ("gameId") WHERE "status" IN ('ready', 'active', 'paused')`,
    );
    await queryRunner.query(`ALTER TABLE "rounds" ALTER COLUMN "status" SET DEFAULT 'ready'`);
    await queryRunner.query(`ALTER TABLE "rounds" ALTER COLUMN "startedAt" DROP NOT NULL`);
    await queryRunner.query(`ALTER TABLE "rounds" ALTER COLUMN "startedAt" DROP DEFAULT`);
    await queryRunner.query(
      `ALTER TABLE "rounds" ADD CONSTRAINT "roundsStartedAtCheck" CHECK (("status" = 'ready') = ("startedAt" IS NULL))`,
    );
  }

  // Fails while a round is ready: such a round has no place in the old schema.
  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "rounds" DROP CONSTRAINT "roundsStartedAtCheck"`);
    await queryRunner.query(`ALTER TABLE "rounds" ALTER COLUMN "startedAt" SET DEFAULT now()`);
    await queryRunner.query(`ALTER TABLE "rounds" ALTER COLUMN "startedAt" SET NOT NULL`);
    await queryRunner.query(`ALTER TABLE "rounds" ALTER COLUMN "status" SET DEFAULT 'active'`);
    await queryRunner.query(`DROP INDEX "public"."roundsOneOpenUq"`);
    await queryRunner.query(
      `CREATE UNIQUE INDEX "roundsOneOpenUq" ON "rounds" ("gameId") WHERE "status" IN ('active', 'paused')`,
    );
    await queryRunner.query(`ALTER TABLE "rounds" DROP CONSTRAINT "roundsStatusCheck"`);
    await queryRunner.query(
      `ALTER TABLE "rounds" ADD CONSTRAINT "roundsStatusCheck" CHECK ("status" IN ('active', 'paused', 'finished', 'aborted'))`,
    );
  }
}
