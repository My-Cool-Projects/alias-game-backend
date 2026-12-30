import { IsInt, ValidateIf } from 'class-validator';

import { IntInRange, ValidationErrorCode } from '../../common/index.js';
import { RoomCodeParamDto } from '../../rooms/dto/room-code-param.dto.js';

/** `word:skip`: the room, and the word the explainer means to skip. */
export class SkipWordDto extends RoomCodeParamDto {
  /** `wordNumber` of `word:assigned`; left out, whatever word is on the screen is skipped. */
  @ValidateIf((_, value) => value !== undefined)
  @IsInt({ message: ValidationErrorCode.MUST_BE_INTEGER })
  @IntInRange(1, Number.MAX_SAFE_INTEGER)
  wordNumber?: number;
}
