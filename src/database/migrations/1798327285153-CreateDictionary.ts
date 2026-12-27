import { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateDictionary1798327285153 implements MigrationInterface {
  name = 'CreateDictionary1798327285153';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "themes" ("id" smallint GENERATED ALWAYS AS IDENTITY NOT NULL, "code" character varying(40) NOT NULL, "isActive" boolean NOT NULL DEFAULT true, CONSTRAINT "themesCodeCheck" CHECK ("code" ~ '^[a-z0-9]+(-[a-z0-9]+)*$'), CONSTRAINT "themesPk" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(`CREATE UNIQUE INDEX "themesCodeUq" ON "themes"  ("code") `);
    await queryRunner.query(
      `CREATE TABLE "theme_translations" ("themeId" smallint NOT NULL, "locale" character varying(2) NOT NULL, "title" character varying(80) NOT NULL, CONSTRAINT "themeTranslationsTitleCheck" CHECK ("title" = btrim("title") AND "title" <> ''), CONSTRAINT "themeTranslationsLocaleCheck" CHECK ("locale" IN ('en', 'ru', 'uk')), CONSTRAINT "themeTranslationsPk" PRIMARY KEY ("themeId", "locale"))`,
    );
    await queryRunner.query(
      `CREATE TABLE "words" ("id" integer GENERATED ALWAYS AS IDENTITY NOT NULL, "themeId" smallint NOT NULL, "language" character varying(2) NOT NULL, "text" character varying(64) NOT NULL, "textNorm" character varying(64) NOT NULL, "addedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "retiredAt" TIMESTAMP WITH TIME ZONE, CONSTRAINT "wordsRetiredAtCheck" CHECK ("retiredAt" IS NULL OR "retiredAt" >= "addedAt"), CONSTRAINT "wordsTextNormCheck" CHECK ("textNorm" = lower("text")), CONSTRAINT "wordsTextCheck" CHECK ("text" = btrim("text") AND "text" <> '' AND "text" !~ '\\s\\s'), CONSTRAINT "wordsLanguageCheck" CHECK ("language" IN ('en', 'ru', 'uk')), CONSTRAINT "wordsPk" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(`CREATE INDEX "wordsPickIdx" ON "words"  ("language", "themeId") `);
    await queryRunner.query(
      `CREATE UNIQUE INDEX "wordsLiveTextUq" ON "words"  ("language", "themeId", "textNorm") WHERE "retiredAt" IS NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "theme_translations" ADD CONSTRAINT "themeTranslationsThemeFk" FOREIGN KEY ("themeId") REFERENCES "themes"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "words" ADD CONSTRAINT "wordsThemeFk" FOREIGN KEY ("themeId") REFERENCES "themes"("id") ON DELETE NO ACTION ON UPDATE NO ACTION`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "words" DROP CONSTRAINT "wordsThemeFk"`);
    await queryRunner.query(
      `ALTER TABLE "theme_translations" DROP CONSTRAINT "themeTranslationsThemeFk"`,
    );
    await queryRunner.query(`DROP INDEX "public"."wordsLiveTextUq"`);
    await queryRunner.query(`DROP INDEX "public"."wordsPickIdx"`);
    await queryRunner.query(`DROP TABLE "words"`);
    await queryRunner.query(`DROP TABLE "theme_translations"`);
    await queryRunner.query(`DROP INDEX "public"."themesCodeUq"`);
    await queryRunner.query(`DROP TABLE "themes"`);
  }
}
