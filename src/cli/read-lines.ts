import { createInterface } from 'node:readline';
import { Writable, type Readable } from 'node:stream';

/** Swallows what readline would echo, so a typed password stays off the screen. */
const silent = new Writable({
  write(_chunk, _encoding, callback) {
    callback();
  },
});

/**
 * Reads one line per prompt from `input`, without echoing what is typed. The
 * prompts go to `output` (stderr in the CLI, so stdout carries only results).
 * Works on a terminal and on a pipe (`printf 'a\nb\n' | ...`).
 *
 * Resolves to fewer lines than prompts when the input ends first, or when
 * Ctrl+C is pressed on a terminal.
 */
export async function readHiddenLines(
  prompts: string[],
  input: Readable & { isTTY?: boolean },
  output: Writable,
): Promise<string[]> {
  const reader = createInterface({ input, output: silent, terminal: input.isTTY === true });
  reader.on('SIGINT', () => reader.close());
  const lines: string[] = [];
  const iterator = reader[Symbol.asyncIterator]();
  try {
    for (const prompt of prompts) {
      output.write(prompt);
      const next = await iterator.next();
      output.write('\n');
      if (next.done) break;
      lines.push(next.value);
    }
  } finally {
    reader.close();
  }
  return lines;
}
