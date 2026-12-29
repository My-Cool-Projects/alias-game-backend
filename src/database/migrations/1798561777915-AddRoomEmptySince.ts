import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Abandoned lobbies (technical spec, A9: the maintenance job cleans up stuck
 * rooms): the job notes since when none of a lobby's players is online and
 * closes the lobby after 30 minutes. Only a lobby carries the mark.
 */
export class AddRoomEmptySince1798561777915 implements MigrationInterface {
  name = 'AddRoomEmptySince1798561777915';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "rooms" ADD "emptySince" TIMESTAMP WITH TIME ZONE`);
    await queryRunner.query(
      `CREATE INDEX "roomsEmptySinceIdx" ON "rooms"  ("emptySince") WHERE "emptySince" IS NOT NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "rooms" ADD CONSTRAINT "roomsEmptySinceCheck" CHECK ("emptySince" IS NULL OR "status" = 'lobby')`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "rooms" DROP CONSTRAINT "roomsEmptySinceCheck"`);
    await queryRunner.query(`DROP INDEX "public"."roomsEmptySinceIdx"`);
    await queryRunner.query(`ALTER TABLE "rooms" DROP COLUMN "emptySince"`);
  }
}
