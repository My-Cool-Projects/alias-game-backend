import { checkWordText, isWordOfLanguage, normalizeWordText } from './word-text.js';

describe('normalizeWordText', () => {
  it.each([
    ['  ice   cream ', 'ice cream'],
    ['хом\u02BCяк', "хом'як"],
    ['хом\u2019як', "хом'як"],
    ['хом`як', "хом'як"],
    ['Ёж', 'Ёж'],
    // "е" and "и" with combining marks: the letters "ё" and "й".
    ['е\u0308ж', 'ёж'],
    ['чаи\u0306', 'чай'],
  ])('turns %j into %j', (text, expected) => {
    expect(normalizeWordText(text)).toBe(expected);
  });
});

describe('isWordOfLanguage', () => {
  it.each([
    ['ёж', 'ru', true],
    ['летучая мышь', 'ru', true],
    ['хот-дог', 'ru', true],
    ['їжак', 'ru', false],
    ["хом'як", 'uk', true],
    ['ґудзик', 'uk', true],
    ['мышь', 'uk', false],
    ['ёж', 'uk', false],
    ['ice cream', 'en', true],
    ['push-up', 'en', true],
    ['кошка', 'en', false],
    ['cat2', 'en', false],
    ['cat-', 'en', false],
  ] as const)('%j in %s: %s', (text, language, expected) => {
    expect(isWordOfLanguage(text, language)).toBe(expected);
  });
});

describe('checkWordText', () => {
  it.each([
    ['  морской   ёж ', 'ru', { text: 'морской ёж' }],
    ['хом\u2019як', 'uk', { text: "хом'як" }],
    ['   ', 'en', { code: 'MUST_NOT_BE_EMPTY' }],
    ['a'.repeat(64), 'en', { text: 'a'.repeat(64) }],
    ['a'.repeat(65), 'en', { code: 'MAX_STRING_LENGTH_64' }],
    ['їжак', 'ru', { code: 'INVALID_WORD_CHARACTERS' }],
  ] as const)('%j in %s', (text, language, expected) => {
    expect(checkWordText(text, language)).toEqual(expected);
  });
});
