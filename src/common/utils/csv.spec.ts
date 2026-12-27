import { parseCsv } from './csv.js';

describe('parseCsv', () => {
  it.each([
    [
      'plain fields',
      'a,b\nc,d\n',
      [
        ['a', 'b'],
        ['c', 'd'],
      ],
    ],
    [
      'CRLF and no final line break',
      'a,b\r\nc,d',
      [
        ['a', 'b'],
        ['c', 'd'],
      ],
    ],
    ['a BOM', '\uFEFFa,b\n', [['a', 'b']]],
    ['empty fields', ',b,\n', [['', 'b', '']]],
    ['a quoted comma', 'a,"b, c"\n', [['a', 'b, c']]],
    ['an escaped quote', '"say ""hi"""\n', [['say "hi"']]],
    ['an apostrophe', "animals,хом'як\n", [['animals', "хом'як"]]],
  ])('parses %s', (_, text, expected) => {
    expect(parseCsv(text).map((row) => row.fields)).toEqual(expected);
  });

  it('numbers rows by their first line, also after a quoted line break', () => {
    expect(parseCsv('a\n"b\nc"\nd\n').map((row) => row.line)).toEqual([1, 2, 4]);
  });

  it('refuses an unclosed quote', () => {
    expect(() => parseCsv('a,"b\n')).toThrow('unclosed quote in the row of line 1');
  });
});
