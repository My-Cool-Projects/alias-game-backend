import { ValidationErrorCode } from '../enums/validation-error-code.enum.js';
import { lengthCode } from './length-code.js';

describe('lengthCode', () => {
  it('gives the code of the limit', () => {
    expect(lengthCode('MIN', 3)).toEqual({ message: ValidationErrorCode.MIN_STRING_LENGTH_3 });
    expect(lengthCode('MAX', 20)).toEqual({ message: ValidationErrorCode.MAX_STRING_LENGTH_20 });
  });

  it('refuses a limit without a code', () => {
    expect(() => lengthCode('MAX', 21)).toThrow('ValidationErrorCode has no MAX_STRING_LENGTH_21');
  });
});
