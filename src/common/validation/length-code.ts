import { ValidationErrorCode } from '../enums/validation-error-code.enum.js';

/**
 * The `{ message }` option of a length rule: the ValidationErrorCode that
 * carries the limit, e.g. MAX_STRING_LENGTH_20. Throws at startup when the
 * code does not exist for the limit, so a changed constant cannot go out with
 * a code that tells the frontend another number.
 */
export function lengthCode(kind: 'MIN' | 'MAX', length: number): { message: ValidationErrorCode } {
  const code = `${kind}_STRING_LENGTH_${length}`;
  if (!(code in ValidationErrorCode)) {
    throw new Error(`ValidationErrorCode has no ${code}`);
  }
  return { message: code as ValidationErrorCode };
}
