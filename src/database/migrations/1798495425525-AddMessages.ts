import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The rooms' chat (game rules, section 6): plain messages, the explainer's
 * hints and the guessers' answers. A message keeps the sender's own id
 * (`clientId`), so that a message sent again is stored once.
 */
export class AddMessages1798495425525 implements MigrationInterface {
  name = 'AddMessages1798495425525';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "messages" ("id" bigint GENERATED ALWAYS AS IDENTITY NOT NULL, "roomId" uuid NOT NULL, "roundId" uuid, "userId" uuid NOT NULL, "clientId" uuid NOT NULL, "kind" character varying(12) NOT NULL, "body" character varying(1000) NOT NULL, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "messagesAnswerLengthCheck" CHECK ("kind" <> 'answer' OR char_length("body") <= 64), CONSTRAINT "messagesKindCheck" CHECK ("kind" IN ('lobby', 'explanation', 'answer')), CONSTRAINT "messagesPk" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "messagesClientUq" ON "messages"  ("userId", "clientId") `,
    );
    await queryRunner.query(`CREATE INDEX "messagesRoundIdx" ON "messages"  ("roundId") `);
    await queryRunner.query(`CREATE INDEX "messagesRoomIdx" ON "messages"  ("roomId", "id") `);
    await queryRunner.query(
      `ALTER TABLE "messages" ADD CONSTRAINT "messagesRoomFk" FOREIGN KEY ("roomId") REFERENCES "rooms"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "messages" ADD CONSTRAINT "messagesRoundFk" FOREIGN KEY ("roundId") REFERENCES "rounds"("id") ON DELETE SET NULL ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "messages" ADD CONSTRAINT "messagesUserFk" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE NO ACTION ON UPDATE NO ACTION`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "messages" DROP CONSTRAINT "messagesUserFk"`);
    await queryRunner.query(`ALTER TABLE "messages" DROP CONSTRAINT "messagesRoundFk"`);
    await queryRunner.query(`ALTER TABLE "messages" DROP CONSTRAINT "messagesRoomFk"`);
    await queryRunner.query(`DROP INDEX "public"."messagesRoomIdx"`);
    await queryRunner.query(`DROP INDEX "public"."messagesRoundIdx"`);
    await queryRunner.query(`DROP INDEX "public"."messagesClientUq"`);
    await queryRunner.query(`DROP TABLE "messages"`);
  }
}
