import { resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { NestFactory } from '@nestjs/core';

import { DictionaryFileError, readDictionary } from '../words/dictionary-files.js';
import { DictionaryImportService } from '../words/dictionary-import.service.js';
import { CliModule } from './cli.module.js';

const USAGE = 'Usage: npm run words:import -- [--dir <directory>] [--dry-run] [--retire-missing]';

/** The repository's starter dictionary, relative to the working directory. */
const DEFAULT_DIR = 'data/dictionary';

/**
 * Loads the dictionary files of a directory (themes.csv, words.<language>.csv)
 * into the database. The files are checked first: any problem stops the
 * import before a single write. Running it again changes nothing.
 *
 * Exit codes: 0 imported (or dry run), 1 refused (problems in the files),
 * 2 wrong usage.
 */
async function main(): Promise<number> {
  let values: { dir?: string; 'dry-run'?: boolean; 'retire-missing'?: boolean };
  try {
    ({ values } = parseArgs({
      options: {
        dir: { type: 'string' },
        'dry-run': { type: 'boolean' },
        'retire-missing': { type: 'boolean' },
      },
      strict: true,
    }));
  } catch (error) {
    process.stderr.write(`${(error as Error).message}\n${USAGE}\n`);
    return 2;
  }

  const dir = resolve(values.dir ?? DEFAULT_DIR);
  let dictionary;
  try {
    dictionary = await readDictionary(dir);
  } catch (error) {
    if (!(error instanceof DictionaryFileError)) throw error;
    const list = error.problems.map((problem) => `\n  ${problem}`).join('');
    process.stderr.write(`${error.message}; nothing was imported.${list}\n`);
    return 1;
  }

  const dryRun = values['dry-run'] === true;
  // No logs: the result is printed below; an unexpected error is thrown.
  const app = await NestFactory.createApplicationContext(CliModule, {
    logger: false,
    abortOnError: false,
  });
  try {
    const result = await app.get(DictionaryImportService).import(dictionary, {
      dryRun,
      retireMissing: values['retire-missing'] === true,
    });
    const lines = [
      `${dryRun ? 'Dry run, nothing was written. ' : ''}From ${dir}:`,
      `  themes: ${result.themesAdded} added, ${result.themesUpdated} updated`,
      ...result.languages.map(
        ({ language, added, retired, unchanged }) =>
          `  ${language}: ${added} added, ${retired} retired, ${unchanged} unchanged`,
      ),
    ];
    process.stdout.write(`${lines.join('\n')}\n`);
    return 0;
  } finally {
    await app.close();
  }
}

process.exitCode = await main();
