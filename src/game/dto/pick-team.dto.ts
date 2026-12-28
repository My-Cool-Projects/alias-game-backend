import { IsIn } from 'class-validator';

import { ValidationErrorCode } from '../../common/index.js';
import { RoomCodeParamDto } from '../../rooms/dto/room-code-param.dto.js';
import { TEAM_NUMBERS } from '../../rooms/rooms.constants.js';
import type { TeamNumber } from '../../rooms/rooms.types.js';

/** `team:join`: the room, and the team the player picks in it. */
export class PickTeamDto extends RoomCodeParamDto {
  @IsIn(TEAM_NUMBERS, { message: ValidationErrorCode.INVALID_TEAM_NO })
  teamNo!: TeamNumber;
}
