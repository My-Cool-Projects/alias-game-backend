import type { Locale } from '../common/index.js';

/** A theme as the dictionary files give it: its code and its title in each interface language. */
export interface DictionaryTheme {
  code: string;
  titles: Record<Locale, string>;
}

/** A word of a dictionary file, normalized (see normalizeWordText). */
export interface DictionaryWord {
  theme: string;
  text: string;
}

/** The content of a dictionary directory: themes.csv and the words.<language>.csv present. */
export interface Dictionary {
  themes: DictionaryTheme[];
  words: Partial<Record<Locale, DictionaryWord[]>>;
}

export interface DictionaryImportOptions {
  /** Reports what would change and writes nothing. */
  dryRun: boolean;
  /**
   * Retires the live words of an imported language that its file no longer
   * lists. Off by default: words added another way (later, the admin panel)
   * would be retired too.
   */
  retireMissing: boolean;
}

export interface LanguageImportResult {
  language: Locale;
  added: number;
  retired: number;
  unchanged: number;
}

export interface DictionaryImportResult {
  themesAdded: number;
  themesUpdated: number;
  languages: LanguageImportResult[];
}

/** A live word, as the import compares it. */
export interface LiveWord {
  id: number;
  themeId: number;
  textNorm: string;
}

/** A word to insert. */
export interface NewWord {
  themeId: number;
  language: Locale;
  text: string;
}
