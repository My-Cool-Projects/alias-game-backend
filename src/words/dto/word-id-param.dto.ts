import { WORD_ID_MAX } from '../words.constants.js';
import { IsId } from '../words.validation.js';

/** The `{id}` of a word route. */
export class WordIdParamDto {
  @IsId(WORD_ID_MAX)
  id!: number;
}
