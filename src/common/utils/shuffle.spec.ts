import { shuffle } from './shuffle.js';

describe('shuffle', () => {
  const items = Array.from({ length: 10 }, (_, index) => index);

  it('returns the same items, and leaves the input alone', () => {
    const input = [...items];

    const result = shuffle(input);

    expect(result.toSorted((a, b) => a - b)).toEqual(items);
    expect(input).toEqual(items);
  });

  it('puts every item at every position', () => {
    // 10 items, 2000 runs: each position sees each item about 200 times.
    const seen = items.map(() => new Set<number>());
    for (let run = 0; run < 2000; run++) {
      shuffle(items).forEach((item, position) => seen[position]!.add(item));
    }

    expect(seen.map((values) => values.size)).toEqual(items.map(() => items.length));
  });

  it('handles no items and one item', () => {
    expect(shuffle([])).toEqual([]);
    expect(shuffle(['a'])).toEqual(['a']);
  });
});
