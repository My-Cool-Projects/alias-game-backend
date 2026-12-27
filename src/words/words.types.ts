import type { Locale } from '../common/index.js';
import type { WORD_STATUSES } from './words.constants.js';

/** A theme with its titles and how many live words it has per game language. */
export interface AdminTheme {
  id: number;
  code: string;
  isActive: boolean;
  titles: Record<Locale, string>;
  liveWords: Record<Locale, number>;
}

export interface NewTheme {
  code: string;
  isActive: boolean;
  titles: Record<Locale, string>;
}

/** Changes to a theme; a field left out stays as it is. */
export interface ThemeChanges {
  code?: string;
  isActive?: boolean;
  titles?: Partial<Record<Locale, string>>;
}

export type WordStatus = (typeof WORD_STATUSES)[number];

/** A page of GET /admin/words: a filter left out matches every word. */
export interface WordFilter {
  language?: Locale;
  themeId?: number;
  /** Part of the word, regardless of case. */
  search?: string;
  status: WordStatus;
  /** The last id of the previous page. */
  after?: number;
  limit: number;
}

export interface WordPage<T> {
  items: T[];
  /** `after` of the next page; null on the last one. */
  nextCursor: number | null;
}

export interface NewWord {
  themeId: number;
  language: Locale;
  text: string;
}

/** POST /admin/words: words of one theme and game language, as sent. */
export interface NewWords {
  themeId: number;
  language: Locale;
  texts: string[];
}

export interface AddedWords<T> {
  added: T[];
  /** Words already live in the theme (regardless of case), or repeated in the request. */
  skipped: string[];
}

/** A new spelling or theme of a word; a field left out stays as it is. */
export interface WordChanges {
  text?: string;
  themeId?: number;
}

/** Where a game's words come from: fixed when the room is created. */
export interface PoolSource {
  language: Locale;
  themeId: number;
  /**
   * The room's creation time: the dictionary version it plays. Words added
   * later, or retired before, are left out.
   */
  asOf: Date;
}

/** A word in a game's pool: what the explainer sees and answers are checked against. */
export interface PoolWord {
  id: number;
  text: string;
  textNorm: string;
}

/** A theme a room can be created with, as GET /themes lists it. */
export interface PlayableTheme {
  id: number;
  code: string;
  titles: Record<Locale, string>;
  /** Live words per game language. */
  words: Record<Locale, number>;
}
