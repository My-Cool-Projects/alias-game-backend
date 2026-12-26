import { IsString } from 'class-validator';

import { MatchesProperty, ValidationErrorCode } from '../../common/index.js';
import { IsNickname, IsPassword, IsUserEmail } from '../../users/user.validation.js';

/** What `npm run admin:create` reads: the same rules as registration and activation. */
export class CreateAdminDto {
  @IsUserEmail()
  email!: string;

  @IsNickname()
  nickname!: string;

  @IsPassword()
  password!: string;

  /** Must equal `password`. */
  @IsString({ message: ValidationErrorCode.MUST_BE_STRING })
  @MatchesProperty('password')
  passwordConfirmation!: string;
}
