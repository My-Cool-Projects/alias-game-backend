import { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateRooms1798387266223 implements MigrationInterface {
  name = 'CreateRooms1798387266223';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "rooms" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "code" character varying(8) NOT NULL, "ownerId" uuid NOT NULL, "language" character varying(2) NOT NULL, "themeId" smallint NOT NULL, "roundSeconds" smallint NOT NULL, "targetScore" smallint NOT NULL DEFAULT '30', "rules" jsonb NOT NULL, "status" character varying(10) NOT NULL DEFAULT 'lobby', "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "closedAt" TIMESTAMP WITH TIME ZONE, CONSTRAINT "roomsClosedAtCheck" CHECK (("status" = 'closed') = ("closedAt" IS NOT NULL)), CONSTRAINT "roomsStatusCheck" CHECK ("status" IN ('lobby', 'playing', 'closed')), CONSTRAINT "roomsRulesCheck" CHECK (jsonb_typeof("rules") = 'object'), CONSTRAINT "roomsTargetScoreCheck" CHECK ("targetScore" > 0), CONSTRAINT "roomsRoundSecondsCheck" CHECK ("roundSeconds" IN (30, 60, 90)), CONSTRAINT "roomsLanguageCheck" CHECK ("language" IN ('en', 'ru', 'uk')), CONSTRAINT "roomsCodeCheck" CHECK ("code" ~ '^[A-HJKMNP-Z2-9]{8}$'), CONSTRAINT "roomsPk" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "roomsOpenIdx" ON "rooms"  ("language", "createdAt") WHERE "status" = 'lobby'`,
    );
    await queryRunner.query(`CREATE UNIQUE INDEX "roomsCodeUq" ON "rooms"  ("code") `);
    await queryRunner.query(
      `CREATE TABLE "room_players" ("roomId" uuid NOT NULL, "userId" uuid NOT NULL, "teamNo" smallint, "joinedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "roomPlayersTeamNoCheck" CHECK ("teamNo" IN (1, 2)), CONSTRAINT "roomPlayersPk" PRIMARY KEY ("roomId", "userId"))`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "roomPlayersUserUq" ON "room_players"  ("userId") `,
    );
    await queryRunner.query(
      `ALTER TABLE "rooms" ADD CONSTRAINT "roomsOwnerFk" FOREIGN KEY ("ownerId") REFERENCES "users"("id") ON DELETE NO ACTION ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "rooms" ADD CONSTRAINT "roomsThemeFk" FOREIGN KEY ("themeId") REFERENCES "themes"("id") ON DELETE NO ACTION ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "room_players" ADD CONSTRAINT "roomPlayersRoomFk" FOREIGN KEY ("roomId") REFERENCES "rooms"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "room_players" ADD CONSTRAINT "roomPlayersUserFk" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "room_players" DROP CONSTRAINT "roomPlayersUserFk"`);
    await queryRunner.query(`ALTER TABLE "room_players" DROP CONSTRAINT "roomPlayersRoomFk"`);
    await queryRunner.query(`ALTER TABLE "rooms" DROP CONSTRAINT "roomsThemeFk"`);
    await queryRunner.query(`ALTER TABLE "rooms" DROP CONSTRAINT "roomsOwnerFk"`);
    await queryRunner.query(`DROP INDEX "public"."roomPlayersUserUq"`);
    await queryRunner.query(`DROP TABLE "room_players"`);
    await queryRunner.query(`DROP INDEX "public"."roomsCodeUq"`);
    await queryRunner.query(`DROP INDEX "public"."roomsOpenIdx"`);
    await queryRunner.query(`DROP TABLE "rooms"`);
  }
}
