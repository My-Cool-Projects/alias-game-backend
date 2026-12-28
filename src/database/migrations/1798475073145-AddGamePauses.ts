import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Pauses of a running game (game rules, section 13). A game is paused, until
 * `pausedUntil`, while a team has fewer than two connected players; its active
 * round is then paused with the time it had left (`remainingMs`). An open
 * round's explainer without a socket has until `explainerAwayUntil` to come
 * back.
 */
export class AddGamePauses1798475073145 implements MigrationInterface {
  name = 'AddGamePauses1798475073145';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "games" ADD "pausedUntil" TIMESTAMP WITH TIME ZONE`);
    await queryRunner.query(
      `ALTER TABLE "rounds" ADD "explainerAwayUntil" TIMESTAMP WITH TIME ZONE`,
    );
    await queryRunner.query(
      `ALTER TABLE "games" ADD CONSTRAINT "gamesPausedUntilCheck" CHECK (("status" = 'paused') = ("pausedUntil" IS NOT NULL))`,
    );
    await queryRunner.query(
      `ALTER TABLE "rounds" ADD CONSTRAINT "roundsRemainingMsPausedCheck" CHECK (("status" = 'paused') = ("remainingMs" IS NOT NULL))`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "rounds" DROP CONSTRAINT "roundsRemainingMsPausedCheck"`);
    await queryRunner.query(`ALTER TABLE "games" DROP CONSTRAINT "gamesPausedUntilCheck"`);
    await queryRunner.query(`ALTER TABLE "rounds" DROP COLUMN "explainerAwayUntil"`);
    await queryRunner.query(`ALTER TABLE "games" DROP COLUMN "pausedUntil"`);
  }
}
