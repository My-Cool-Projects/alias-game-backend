import { answerLimitErrors } from './answer-limits.js';

describe('answerLimitErrors', () => {
  it('takes up to 64 characters in up to 5 words', () => {
    expect(answerLimitErrors('cat')).toEqual([]);
    expect(answerLimitErrors('a b  c d e')).toEqual([]);
    expect(answerLimitErrors('x'.repeat(64))).toEqual([]);
  });

  it('refuses a sixth word and a 65th character, both at once too', () => {
    expect(answerLimitErrors('a b c d e f')).toEqual([{ field: 'text', code: 'MAX_WORDS_5' }]);
    expect(answerLimitErrors('x'.repeat(65))).toEqual([
      { field: 'text', code: 'MAX_STRING_LENGTH_64' },
    ]);
    expect(answerLimitErrors(`${'word '.repeat(13)}word`)).toEqual([
      { field: 'text', code: 'MAX_STRING_LENGTH_64' },
      { field: 'text', code: 'MAX_WORDS_5' },
    ]);
  });
});
