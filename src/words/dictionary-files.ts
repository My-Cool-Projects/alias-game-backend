import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { LOCALES, parseCsv, type Locale } from '../common/index.js';
import { isWordOfLanguage, normalizeWordText } from './word-text.js';
import {
  THEME_CODE_MAX_LENGTH,
  THEME_CODE_PATTERN,
  THEME_TITLE_MAX_LENGTH,
  WORD_MAX_LENGTH,
} from './words.constants.js';
import type { Dictionary, DictionaryTheme, DictionaryWord } from './words.types.js';

/** Why the dictionary files cannot be imported: one `file:line: problem` per item. */
export class DictionaryFileError extends Error {
  constructor(readonly problems: string[]) {
    super(`The dictionary files have ${problems.length} problem(s)`);
    this.name = 'DictionaryFileError';
  }
}

const THEMES_FILE = 'themes.csv';
const THEMES_HEADER = ['code', ...LOCALES];
const WORDS_HEADER = ['theme', 'text'];
const themeCodePattern = new RegExp(THEME_CODE_PATTERN);

/**
 * Reads a dictionary directory: `themes.csv` (code and a title per interface
 * language) and, for each game language present, `words.<language>.csv`
 * (theme code and word). Every problem is collected before failing, so one
 * run lists them all.
 */
export async function readDictionary(dir: string): Promise<Dictionary> {
  const problems: string[] = [];
  const themesText = await readOptional(join(dir, THEMES_FILE));
  if (themesText === undefined) throw new DictionaryFileError([`${THEMES_FILE}: not found`]);
  const themes = parseThemes(themesText, problems);
  const codes = new Set(themes.map((theme) => theme.code));

  const words: Dictionary['words'] = {};
  for (const language of LOCALES) {
    const file = `words.${language}.csv`;
    const text = await readOptional(join(dir, file));
    if (text !== undefined) {
      words[language] = parseWords(file, text, language, codes, problems);
    }
  }

  if (problems.length > 0) throw new DictionaryFileError(problems);
  return { themes, words };
}

function parseThemes(text: string, problems: string[]): DictionaryTheme[] {
  const rows = rowsOf(THEMES_FILE, text, THEMES_HEADER, problems);
  const themes: DictionaryTheme[] = [];
  const seen = new Set<string>();
  for (const { line, fields } of rows) {
    const at = `${THEMES_FILE}:${line}`;
    const [code = '', ...titleFields] = fields.map((field) => field.trim());
    if (!themeCodePattern.test(code) || code.length > THEME_CODE_MAX_LENGTH) {
      problems.push(
        `${at}: theme code "${code}" is not lower-case Latin with hyphens, up to ${THEME_CODE_MAX_LENGTH} characters`,
      );
      continue;
    }
    if (seen.has(code)) {
      problems.push(`${at}: theme "${code}" is listed twice`);
      continue;
    }
    seen.add(code);
    const titles = {} as Record<Locale, string>;
    LOCALES.forEach((locale, index) => {
      const title = titleFields[index] ?? '';
      if (title === '' || title.length > THEME_TITLE_MAX_LENGTH) {
        problems.push(
          `${at}: the ${locale} title must have 1-${THEME_TITLE_MAX_LENGTH} characters`,
        );
      }
      titles[locale] = title;
    });
    themes.push({ code, titles });
  }
  return themes;
}

function parseWords(
  file: string,
  text: string,
  language: Locale,
  codes: Set<string>,
  problems: string[],
): DictionaryWord[] {
  const words: DictionaryWord[] = [];
  const seen = new Map<string, number>();
  for (const { line, fields } of rowsOf(file, text, WORDS_HEADER, problems)) {
    const at = `${file}:${line}`;
    const theme = (fields[0] ?? '').trim();
    const word = normalizeWordText(fields[1] ?? '');
    if (!codes.has(theme)) {
      problems.push(`${at}: unknown theme "${theme}" (not in ${THEMES_FILE})`);
      continue;
    }
    if (word.length === 0 || word.length > WORD_MAX_LENGTH) {
      problems.push(`${at}: a word must have 1-${WORD_MAX_LENGTH} characters`);
      continue;
    }
    if (!isWordOfLanguage(word, language)) {
      problems.push(`${at}: "${word}" is not spelled with ${language} letters`);
      continue;
    }
    const key = `${theme}\n${word.toLowerCase()}`;
    const first = seen.get(key);
    if (first !== undefined) {
      problems.push(`${at}: "${word}" repeats line ${first} in theme "${theme}"`);
      continue;
    }
    seen.set(key, line);
    words.push({ theme, text: word });
  }
  return words;
}

/** The data rows, after checking the header; blank lines and rows of the wrong width are left out. */
function rowsOf(file: string, text: string, header: string[], problems: string[]) {
  let rows: ReturnType<typeof parseCsv>;
  try {
    rows = parseCsv(text);
  } catch (error) {
    problems.push(`${file}: ${(error as Error).message}`);
    return [];
  }
  const [first, ...data] = rows;
  if (first?.fields.join(',') !== header.join(',')) {
    problems.push(`${file}:1: the header must be "${header.join(',')}"`);
    return [];
  }
  return data.filter(({ line, fields }) => {
    if (fields.every((field) => field.trim() === '')) return false;
    if (fields.length !== header.length) {
      problems.push(`${file}:${line}: expected ${header.length} fields, got ${fields.length}`);
      return false;
    }
    return true;
  });
}

/** The file's text, or undefined when it does not exist. */
async function readOptional(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}
