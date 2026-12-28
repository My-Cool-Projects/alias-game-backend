import { Transform } from 'class-transformer';
import { IsNotEmpty, IsString, Matches, MaxLength } from 'class-validator';

import { lengthCode, trimString, ValidationErrorCode } from '../../common/index.js';
import { RoomCodeParamDto } from '../../rooms/dto/room-code-param.dto.js';
import { ANSWER_MAX_LENGTH, ANSWER_MAX_WORDS } from '../game.constants.js';

/** Up to ANSWER_MAX_WORDS words separated by spaces; an empty text is IsNotEmpty's. */
const AT_MOST_WORDS = new RegExp(`^(?:\\S+(?:\\s+\\S+){0,${ANSWER_MAX_WORDS - 1}})?$`, 'u');

/**
 * `chat:message`: in sprint 4 an answer of the explainer's team, as the rules
 * limit it (section 6). Sprint 5 opens it to the explainer's hints and the
 * lobby chat.
 */
export class ChatMessageDto extends RoomCodeParamDto {
  @Transform(trimString)
  @IsString({ message: ValidationErrorCode.MUST_BE_STRING })
  @IsNotEmpty({ message: ValidationErrorCode.MUST_NOT_BE_EMPTY })
  @MaxLength(ANSWER_MAX_LENGTH, lengthCode('MAX', ANSWER_MAX_LENGTH))
  @Matches(AT_MOST_WORDS, { message: ValidationErrorCode.MAX_WORDS_5 })
  text!: string;
}
