import { IntersectionType, PartialType } from '@nestjs/swagger';

import { CreateRoomDto } from '../../rooms/dto/create-room.dto.js';
import { RoomCodeParamDto } from '../../rooms/dto/room-code-param.dto.js';

/**
 * `room:settings`: the room, and the settings the host changes, with the
 * rules of POST /rooms. A field is left out to keep it; `null` is refused.
 */
export class RoomSettingsDto extends IntersectionType(
  RoomCodeParamDto,
  PartialType(CreateRoomDto, { skipNullProperties: false }),
) {}
