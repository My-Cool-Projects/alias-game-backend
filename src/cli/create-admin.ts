import { parseArgs } from 'node:util';

import { NestFactory } from '@nestjs/core';

import { CliModule } from './cli.module.js';
import { CreateAdminError, CreateAdminService } from './create-admin.service.js';
import { readHiddenLines } from './read-lines.js';

const USAGE = 'Usage: npm run admin:create -- --email <email> --nickname <nickname>';

/**
 * Creates an activated administrator account. The password is asked twice
 * and not echoed; it never goes on the command line, where shell history and
 * the process list would keep it. On a pipe, the two lines of stdin are read.
 *
 * Exit codes: 0 created, 1 refused (invalid or taken details), 2 wrong usage.
 */
async function main(): Promise<number> {
  let values: { email?: string; nickname?: string };
  try {
    ({ values } = parseArgs({
      options: { email: { type: 'string' }, nickname: { type: 'string' } },
      strict: true,
    }));
  } catch (error) {
    process.stderr.write(`${(error as Error).message}\n${USAGE}\n`);
    return 2;
  }
  if (values.email === undefined || values.nickname === undefined) {
    process.stderr.write(`${USAGE}\n`);
    return 2;
  }

  const [password, passwordConfirmation] = await readHiddenLines(
    ['Password: ', 'Repeat the password: '],
    process.stdin,
    process.stderr,
  );
  if (password === undefined || passwordConfirmation === undefined) {
    process.stderr.write('Cancelled: no account was created.\n');
    return 1;
  }

  // No logs: a refusal is reported below, and an unexpected error (the
  // database down, say) is thrown, so Node prints it and exits with 1.
  const app = await NestFactory.createApplicationContext(CliModule, {
    logger: false,
    abortOnError: false,
  });
  try {
    const admin = await app
      .get(CreateAdminService)
      .create({ email: values.email, nickname: values.nickname, password, passwordConfirmation });
    process.stdout.write(`Created admin ${admin.nickname} <${admin.email}> (id ${admin.id}).\n`);
    return 0;
  } catch (error) {
    if (!(error instanceof CreateAdminError)) throw error;
    const fields = error.fields.map(({ field, code }) => `\n  ${field}: ${code}`).join('');
    process.stderr.write(`${error.message}; no account was created.${fields}\n`);
    return 1;
  } finally {
    await app.close();
  }
}

process.exitCode = await main();
