import { isWordOfLanguage, normalizeWordText } from './word-text.js';

describe('normalizeWordText', () => {
  it.each([
    ['  ice   cream ', 'ice cream'],
    ['хом\u02BCяк', "хом'як"],
    ['хом\u2019як', "хом'як"],
    ['хом`як', "хом'як"],
    ['Ёж', 'Ёж'],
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
