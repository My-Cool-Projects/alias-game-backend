import { normalizeWordText } from './word-text.js';

/** Punctuation and spaces at the start or the end of an answer: "кот?", «кот», "(кот)". */
const EDGE_PUNCTUATION = /^[\p{P}\s]+|[\p{P}\s]+$/gu;

/**
 * An answer as it is compared with the word (game rules, section 8): composed
 * letters, one kind of apostrophe, one space between words, punctuation at
 * the ends dropped, lower case.
 *
 * Nothing else is forgiven: "е" and "ё" stay different, hyphens other than
 * "-" (– —) and look-alike letters of another alphabet (Latin "o" in "кот")
 * do not match, and a hyphen is not a space.
 */
export function normalizeAnswer(answer: string): string {
  return normalizeWordText(answer.replaceAll(EDGE_PUNCTUATION, '')).toLowerCase();
}

/**
 * Whether an answer names the word: all of it, ignoring case.
 *
 * @param textNorm the word's `textNorm`: its stored text in lower case.
 */
export function isCorrectAnswer(answer: string, textNorm: string): boolean {
  return normalizeAnswer(answer) === textNorm;
}
