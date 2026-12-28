import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddRoomVersion1798458287733 implements MigrationInterface {
  name = 'AddRoomVersion1798458287733';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "rooms" ADD "version" integer NOT NULL DEFAULT '0'`);
    await queryRunner.query(
      `ALTER TABLE "rooms" ADD CONSTRAINT "roomsVersionCheck" CHECK ("version" >= 0)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "rooms" DROP CONSTRAINT "roomsVersionCheck"`);
    await queryRunner.query(`ALTER TABLE "rooms" DROP COLUMN "version"`);
  }
}
