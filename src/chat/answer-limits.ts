import { lengthCode, ValidationErrorCode, type FieldValidationError } from '../common/index.js';
import { ANSWER_MAX_LENGTH, ANSWER_MAX_WORDS } from '../game/game.constants.js';

/** Up to ANSWER_MAX_WORDS words separated by spaces. */
const AT_MOST_WORDS = new RegExp(`^\\S+(?:\\s+\\S+){0,${ANSWER_MAX_WORDS - 1}}$`, 'u');

/**
 * What breaks the limits of an answer (game rules, section 6), as
 * VALIDATION_FAILED lists it for `text`: none for a fitting one. The text is
 * already trimmed and not empty.
 */
export function answerLimitErrors(text: string): FieldValidationError[] {
  const errors: FieldValidationError[] = [];
  if (text.length > ANSWER_MAX_LENGTH) {
    errors.push({ field: 'text', code: lengthCode('MAX', ANSWER_MAX_LENGTH).message });
  }
  if (!AT_MOST_WORDS.test(text))
    errors.push({ field: 'text', code: ValidationErrorCode.MAX_WORDS_5 });
  return errors;
}
