import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddEmailChangeTokens1798317620093 implements MigrationInterface {
  name = 'AddEmailChangeTokens1798317620093';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // Added by hand: TypeORM compares CHECK constraints by name only, so the
    // generator does not see the new 'emailChange' value in the purpose list.
    await queryRunner.query(`ALTER TABLE "email_tokens" DROP CONSTRAINT "emailTokensPurposeCheck"`);
    await queryRunner.query(`
      ALTER TABLE "email_tokens"
        ADD CONSTRAINT "emailTokensPurposeCheck"
        CHECK ("purpose" IN ('activation', 'passwordReset', 'emailChange'))
    `);
    // Generated.
    await queryRunner.query(`ALTER TABLE "email_tokens" ADD "newEmail" character varying(255)`);
    await queryRunner.query(`
      ALTER TABLE "email_tokens"
        ADD CONSTRAINT "emailTokensNewEmailCheck"
        CHECK (("purpose" = 'emailChange') = ("newEmail" IS NOT NULL) AND "newEmail" = lower("newEmail"))
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "email_tokens" DROP CONSTRAINT "emailTokensNewEmailCheck"`,
    );
    await queryRunner.query(`ALTER TABLE "email_tokens" DROP COLUMN "newEmail"`);
    // Pending email changes cannot exist without the column: their links stop working.
    await queryRunner.query(`DELETE FROM "email_tokens" WHERE "purpose" = 'emailChange'`);
    await queryRunner.query(`ALTER TABLE "email_tokens" DROP CONSTRAINT "emailTokensPurposeCheck"`);
    await queryRunner.query(`
      ALTER TABLE "email_tokens"
        ADD CONSTRAINT "emailTokensPurposeCheck"
        CHECK ("purpose" IN ('activation', 'passwordReset'))
    `);
  }
}
