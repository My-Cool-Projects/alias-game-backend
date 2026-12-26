import { ApiProperty } from '@nestjs/swagger';

import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

import { ValidationErrorCode } from '../../common/index.js';
import { PASSWORD_MAX_LENGTH } from '../../users/user.constants.js';
import { IsUserEmail } from '../../users/user.validation.js';

export class ChangeEmailDto {
  /** The new address; the confirmation link is sent there. Stored lower-cased. */
  @IsUserEmail()
  email!: string;

  /** The account's password: moving the email needs it, not only a session. */
  @ApiProperty({ maxLength: PASSWORD_MAX_LENGTH, format: 'password' })
  @IsString({ message: ValidationErrorCode.MUST_BE_STRING })
  @IsNotEmpty({ message: ValidationErrorCode.MUST_NOT_BE_EMPTY })
  @MaxLength(PASSWORD_MAX_LENGTH, { message: ValidationErrorCode.MAX_STRING_LENGTH_128 })
  currentPassword!: string;
}
