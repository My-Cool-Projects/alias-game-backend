import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The server's settings, in one row: for now the maintenance mode (game
 * rules, section 13), off. The row is there from the start, so the settings
 * are read and updated, never inserted.
 */
export class AddAppSettings1798576047994 implements MigrationInterface {
  name = 'AddAppSettings1798576047994';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "app_settings" ("id" smallint NOT NULL, "maintenance" boolean NOT NULL DEFAULT false, "maintenanceSince" TIMESTAMP WITH TIME ZONE, "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "appSettingsMaintenanceSinceCheck" CHECK (("maintenanceSince" IS NULL) = (NOT "maintenance")), CONSTRAINT "appSettingsSingleRowCheck" CHECK ("id" = 1), CONSTRAINT "appSettingsPk" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(`INSERT INTO "app_settings" ("id") VALUES (1)`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "app_settings"`);
  }
}
