// What load/seed.js writes and load/game.js signs in with and plays.

export const PASSWORD = 'load-test-password';
export const THEME_CODE = 'load-test';
export const WORD_COUNT = 500;

/** The account of a player, by its index from 0. */
export const emailOf = (index) => `load${index}@example.com`;
export const nicknameOf = (index) => `load${index}`;

/** Word 17 is "loadword17", so that a hint can name it by its number. */
export const wordOf = (number) => `loadword${number}`;
export const numberOf = (word) => Number(word.replace('loadword', ''));
