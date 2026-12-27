import { registerDecorator } from 'class-validator';

import { ValidationErrorCode } from '../enums/validation-error-code.enum.js';

/**
 * An integer must be from `min` to `max`; fails with OUT_OF_RANGE. Anything
 * that is not an integer passes: pair it with `@IsInt()`, so "abc" gets
 * MUST_BE_INTEGER alone rather than both codes.
 */
export function IntInRange(min: number, max: number): PropertyDecorator {
  return (target, propertyName) => {
    registerDecorator({
      name: 'intInRange',
      target: target.constructor,
      propertyName: String(propertyName),
      constraints: [min, max],
      options: { message: ValidationErrorCode.OUT_OF_RANGE },
      validator: {
        validate: (value: unknown) =>
          !Number.isInteger(value) || ((value as number) >= min && (value as number) <= max),
      },
    });
  };
}
