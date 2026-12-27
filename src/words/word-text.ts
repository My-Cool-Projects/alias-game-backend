import type { Locale } from '../common/index.js';

/** Apostrophes people type for the Ukrainian apostrophe (ʼ ’ ‘ `): all become '. */
const APOSTROPHES = /[\u02BC\u2019\u2018`]/g;

/**
 * Letters a word of each game language may hold, besides spaces, hyphens and
 * the apostrophe. Russian and Ukrainian share Cyrillic but not every letter:
 * ы, э, ъ, ё are Russian only, і, ї, є, ґ Ukrainian only. Catches a word added
 * to the wrong language; the chat itself accepts any language.
 */
const WORD_PATTERNS: Record<Locale, RegExp> = {
  en: /^[a-z]+(?:[ '-][a-z]+)*$/i,
  ru: /^[а-яё]+(?:[ -][а-яё]+)*$/i,
  uk: /^[а-щьюяєіїґ]+(?:[ '-][а-щьюяєіїґ]+)*$/i,
};

/**
 * A word as it is stored and compared: trimmed, one space between words, one
 * kind of apostrophe. Case and "е"/"ё" are kept.
 */
export function normalizeWordText(text: string): string {
  return text.trim().replaceAll(/\s+/g, ' ').replaceAll(APOSTROPHES, "'");
}

/** Whether a normalized word is spelled with the letters of the language. */
export function isWordOfLanguage(text: string, language: Locale): boolean {
  return WORD_PATTERNS[language].test(text);
}
