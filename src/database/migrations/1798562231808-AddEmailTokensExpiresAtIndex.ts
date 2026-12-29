import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The maintenance job deletes the links that expired a week ago (technical
 * spec, A9): the index finds them, as refreshTokenFamiliesExpiresAtIdx finds
 * the refresh token families.
 */
export class AddEmailTokensExpiresAtIndex1798562231808 implements MigrationInterface {
  name = 'AddEmailTokensExpiresAtIndex1798562231808';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE INDEX "emailTokensExpiresAtIdx" ON "email_tokens"  ("expiresAt") `,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX "public"."emailTokensExpiresAtIdx"`);
  }
}
