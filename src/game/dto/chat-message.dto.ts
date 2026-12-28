import { Transform } from 'class-transformer';
import { IsNotEmpty, IsString, IsUUID, MaxLength } from 'class-validator';

import { MESSAGE_MAX_LENGTH } from '../../chat/chat.constants.js';
import { lengthCode, trimString, ValidationErrorCode } from '../../common/index.js';
import { RoomCodeParamDto } from '../../rooms/dto/room-code-param.dto.js';

/**
 * `chat:message`: a message to the room's chat. What it is (a hint, an
 * answer, a plain message) and its tighter limits for an answer follow from
 * the writer's place in the game (GameService.say).
 */
export class ChatMessageDto extends RoomCodeParamDto {
  /** The sender's own id of the message (a UUID): sent again, it is the same message. */
  @IsUUID('all', { message: ValidationErrorCode.INVALID_CLIENT_ID })
  clientId!: string;

  @Transform(trimString)
  @IsString({ message: ValidationErrorCode.MUST_BE_STRING })
  @IsNotEmpty({ message: ValidationErrorCode.MUST_NOT_BE_EMPTY })
  @MaxLength(MESSAGE_MAX_LENGTH, lengthCode('MAX', MESSAGE_MAX_LENGTH))
  text!: string;
}
