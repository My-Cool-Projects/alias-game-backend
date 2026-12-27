import { THEME_ID_MAX } from '../words.constants.js';
import { IsId } from '../words.validation.js';

/** The `{id}` of a theme route. */
export class ThemeIdParamDto {
  @IsId(THEME_ID_MAX)
  id!: number;
}
