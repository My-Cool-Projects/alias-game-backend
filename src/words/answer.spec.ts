import { isCorrectAnswer, normalizeAnswer } from './answer.js';

describe('normalizeAnswer', () => {
  it.each([
    ['Кот', 'кот'],
    ['  Морской   Ёж ', 'морской ёж'],
    ['кот?', 'кот'],
    ['«кот»!!', 'кот'],
    ['(кот) .', 'кот'],
    ['хом\u2019як', "хом'як"],
    ['е\u0308ж', 'ёж'],
    ['хот-дог...', 'хот-дог'],
    ['?!', ''],
  ])('turns %j into %j', (answer, expected) => {
    expect(normalizeAnswer(answer)).toBe(expected);
  });
});

describe('isCorrectAnswer', () => {
  it.each([
    // Case and the edges are forgiven.
    ['ЁЖ', 'ёж', true],
    ['ёж!', 'ёж', true],
    ['  Ice   Cream ', 'ice cream', true],
    ['ХОМ\u02BCЯК', "хом'як", true],
    ['хот-дог', 'хот-дог', true],
    // Nothing else is.
    ['еж', 'ёж', false],
    ['ёжик', 'ёж', false],
    ['морской', 'морской ёж', false],
    ['ёж морской', 'морской ёж', false],
    ['кошка', 'кот', false],
    ['к,от', 'кот', false],
    ['хот дог', 'хот-дог', false],
    ['хот\u2013дог', 'хот-дог', false],
    ['хотдог', 'хот-дог', false],
    // Look-alike letters of another alphabet: a Latin "o", a Latin "i".
    ['к\u006Fт', 'кот', false],
    ['в\u0069тер', 'вітер', false],
    ['', 'кот', false],
  ])('%j for %j: %s', (answer, textNorm, expected) => {
    expect(isCorrectAnswer(answer, textNorm)).toBe(expected);
  });
});
