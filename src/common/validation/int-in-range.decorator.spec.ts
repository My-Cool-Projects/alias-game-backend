import { validateSync } from 'class-validator';

import { IntInRange } from './int-in-range.decorator.js';

class Target {
  @IntInRange(1, 10)
  value!: unknown;
}

const errorsOf = (value: unknown) => {
  const target = new Target();
  target.value = value;
  return validateSync(target).map((error) => error.constraints);
};

describe('IntInRange', () => {
  it.each([1, 10])('accepts %j', (value) => {
    expect(errorsOf(value)).toEqual([]);
  });

  it.each([0, 11, -1])('refuses %j with OUT_OF_RANGE', (value) => {
    expect(errorsOf(value)).toEqual([{ intInRange: 'OUT_OF_RANGE' }]);
  });

  it.each([Number.NaN, 1.5, '5', undefined])('leaves %j to @IsInt()', (value) => {
    expect(errorsOf(value)).toEqual([]);
  });
});
