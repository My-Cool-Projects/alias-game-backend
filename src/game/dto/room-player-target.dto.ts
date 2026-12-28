import { IsUUID } from 'class-validator';

import { ValidationErrorCode } from '../../common/index.js';
import { RoomCodeParamDto } from '../../rooms/dto/room-code-param.dto.js';

/** `room:kick`, `room:host`: the room, and the player of it the host names. */
export class RoomPlayerTargetDto extends RoomCodeParamDto {
  @IsUUID('all', { message: ValidationErrorCode.INVALID_USER_ID })
  userId!: string;
}
