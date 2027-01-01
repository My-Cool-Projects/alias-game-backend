// Fills the database of the load test: accounts and a dictionary.
//   node --env-file=load/.env load/seed.js [accounts]
// It may run again: what is there already stays.

import { PasswordHasher } from '@nestjs/authentication';

import pg from 'pg';

import { emailOf, nicknameOf, PASSWORD, THEME_CODE, WORD_COUNT, wordOf } from './lib/data.js';

const accounts = Number(process.argv[2] ?? 1000);
if (!Number.isInteger(accounts) || accounts < 1) {
  throw new Error('The number of accounts must be a positive integer');
}

const database = process.env.DATABASE_NAME ?? '';
if (!database.endsWith('_load')) {
  throw new Error(`Refusing to fill "${database}": the name of a load test database ends in _load`);
}

const range = (length) => Array.from({ length }, (_, index) => index);

const client = new pg.Client({
  host: process.env.DATABASE_HOST,
  port: Number(process.env.DATABASE_PORT),
  user: process.env.DATABASE_USER,
  password: process.env.DATABASE_PASSWORD,
  database,
});
await client.connect();

try {
  await client.query('BEGIN');

  // One hash for all: each costs as much as a sign-in. The cost is the app's own.
  const passwordHash = await new PasswordHasher().hash(PASSWORD);
  const users = await client.query(
    `INSERT INTO "users" ("email", "nickname", "nicknameNorm", "dataConsentAt", "passwordHash", "activatedAt")
     SELECT "email", "nickname", lower("nickname"), now(), $3, now()
     FROM unnest($1::varchar[], $2::varchar[]) AS "account" ("email", "nickname")
     ON CONFLICT DO NOTHING`,
    [range(accounts).map(emailOf), range(accounts).map(nicknameOf), passwordHash],
  );

  await client.query(`INSERT INTO "themes" ("code") VALUES ($1) ON CONFLICT DO NOTHING`, [
    THEME_CODE,
  ]);
  const {
    rows: [{ id: themeId }],
  } = await client.query(`SELECT "id" FROM "themes" WHERE "code" = $1`, [THEME_CODE]);
  await client.query(
    `INSERT INTO "theme_translations" ("themeId", "locale", "title")
     SELECT $1, "locale", 'Load test' FROM unnest(ARRAY['en', 'ru', 'uk']) AS "locale"
     ON CONFLICT DO NOTHING`,
    [themeId],
  );
  const words = await client.query(
    `INSERT INTO "words" ("themeId", "language", "text", "textNorm")
     SELECT $1, 'en', "text", lower("text") FROM unnest($2::varchar[]) AS "text"
     ON CONFLICT DO NOTHING`,
    [themeId, range(WORD_COUNT).map((index) => wordOf(index + 1))],
  );

  await client.query('COMMIT');
  console.log(`Added ${users.rowCount} accounts and ${words.rowCount} words to ${database}`);
} finally {
  await client.end();
}
