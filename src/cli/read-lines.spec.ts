import { PassThrough, Readable } from 'node:stream';

import { readHiddenLines } from './read-lines.js';

function collect(): { stream: PassThrough; text: () => string } {
  const stream = new PassThrough();
  const chunks: Buffer[] = [];
  stream.on('data', (chunk: Buffer) => chunks.push(chunk));
  return { stream, text: () => Buffer.concat(chunks).toString() };
}

describe('readHiddenLines', () => {
  it('reads one line per prompt and writes only the prompts', async () => {
    const output = collect();

    const lines = await readHiddenLines(
      ['Password: ', 'Repeat: '],
      Readable.from(['my secret\n', ' spaced too \n']),
      output.stream,
    );

    expect(lines).toEqual(['my secret', ' spaced too ']);
    expect(output.text()).toBe('Password: \nRepeat: \n');
  });

  it('returns fewer lines when the input ends first', async () => {
    const lines = await readHiddenLines(
      ['Password: ', 'Repeat: '],
      Readable.from(['only one\n']),
      collect().stream,
    );

    expect(lines).toEqual(['only one']);
  });
});
