import { ApiProperty } from '@nestjs/swagger';

import { Transform } from 'class-transformer';
import { IsString, Matches } from 'class-validator';

import { ValidationErrorCode } from '../../common/index.js';
import { ROOM_CODE_PATTERN } from '../rooms.constants.js';

/** The `{code}` of a room route; case is ignored, as players may type it. */
export class RoomCodeParamDto {
  @ApiProperty({ pattern: ROOM_CODE_PATTERN, example: 'K7P2QX9M' })
  @Transform(({ value }) => (typeof value === 'string' ? value.toUpperCase() : value))
  @IsString({ message: ValidationErrorCode.MUST_BE_STRING })
  @Matches(new RegExp(ROOM_CODE_PATTERN), { message: ValidationErrorCode.INVALID_ROOM_CODE })
  code!: string;
}
