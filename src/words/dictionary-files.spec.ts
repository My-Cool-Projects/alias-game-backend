import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { DictionaryFileError, readDictionary } from './dictionary-files.js';

const THEMES = 'code,en,ru,uk\nanimals,Animals,Животные,Тварини\n';

describe('readDictionary', () => {
  let dir: string;

  const write = async (files: Record<string, string>) => {
    for (const [name, text] of Object.entries(files)) await writeFile(join(dir, name), text);
  };

  const problemsOf = async () => {
    const error = await readDictionary(dir).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(DictionaryFileError);
    return (error as DictionaryFileError).problems;
  };

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'dictionary-'));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('needs themes.csv', async () => {
    expect(await problemsOf()).toEqual(['themes.csv: not found']);
  });

  it('reads the themes and the word files present, normalized', async () => {
    await write({
      'themes.csv': THEMES,
      'words.uk.csv': 'theme,text\nanimals,  хом\u2019як \nanimals,"золота  рибка"\n\n',
    });

    expect(await readDictionary(dir)).toEqual({
      themes: [{ code: 'animals', titles: { en: 'Animals', ru: 'Животные', uk: 'Тварини' } }],
      words: {
        uk: [
          { theme: 'animals', text: "хом'як" },
          { theme: 'animals', text: 'золота рибка' },
        ],
      },
    });
  });

  it('lists every problem with its file and line', async () => {
    await write({
      'themes.csv': `${THEMES}Sci Fi,Sci-fi,Фантастика,Фантастика\nfood,Food,,Їжа\n`,
      'words.ru.csv': [
        'theme,text',
        'animals,ёж',
        'animals,Ёж',
        'animals,їжак',
        'plants,роза',
        'animals,',
        'animals,ёж,лишнее',
      ].join('\n'),
      'words.en.csv': 'word,theme\n',
    });

    expect(await problemsOf()).toEqual([
      'themes.csv:3: theme code "Sci Fi" is not lower-case Latin with hyphens, up to 40 characters',
      'themes.csv:4: the ru title must have 1-80 characters',
      'words.en.csv:1: the header must be "theme,text"',
      'words.ru.csv:7: expected 2 fields, got 3',
      'words.ru.csv:3: "Ёж" repeats line 2 in theme "animals"',
      'words.ru.csv:4: "їжак" is not spelled with ru letters',
      'words.ru.csv:5: unknown theme "plants" (not in themes.csv)',
      'words.ru.csv:6: a word must have 1-64 characters',
    ]);
  });
});
