import { CurrentUser } from '@nestjs/authentication';
import { Can } from '@nestjs/authorization';
import { Body, Controller, HttpCode, HttpStatus, Post } from '@nestjs/common';
import {
  ApiAcceptedResponse,
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';

import { ErrorResponseDto } from '../common/index.js';
import { RateLimit } from '../throttling/rate-limit.decorator.js';
import type { User } from '../users/user.entity.js';
import { ChangeEmailDto } from './dto/change-email.dto.js';
import { EmailChangeService } from './email-change.service.js';

/**
 * /me/email: in the auth module, like /me/password, since the users module
 * cannot import auth without a cycle. The link is confirmed at
 * POST /auth/email/confirm (AuthController).
 */
@ApiTags('me')
@ApiBearerAuth()
// Any signed-in user, for their own account.
@Can.Anyone()
@Controller('me')
export class EmailChangeController {
  constructor(private readonly emailChange: EmailChangeService) {}

  @Post('email')
  @RateLimit('sendsEmail')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: 'Ask to change the email',
    description:
      'Checks the password, then emails a link (valid 24 hours, single use) to the new ' +
      'address: FRONTEND_URL/confirm-email?token=... The account keeps its current email ' +
      'until the link is opened. Asking again makes the previous link stop working.',
  })
  @ApiAcceptedResponse({ description: 'The confirmation email is queued.' })
  @ApiBadRequestResponse({
    type: ErrorResponseDto,
    description:
      'code INVALID_CURRENT_PASSWORD: the password is wrong. code VALIDATION_FAILED; ' +
      '`details` lists `{ field, code }`, with codes such as INVALID_EMAIL, ' +
      'MUST_NOT_BE_EMPTY, or SAME_EMAIL for the current address.',
  })
  @ApiUnauthorizedResponse({
    type: ErrorResponseDto,
    description:
      'code MISSING_CREDENTIALS, UNAUTHORIZED, SESSION_REPLACED or SESSION_ENDED: no valid ' +
      'session. The client refreshes the token or signs in again.',
  })
  @ApiConflictResponse({
    type: ErrorResponseDto,
    description: 'code EMAIL_TAKEN: another account has this email.',
  })
  async request(@CurrentUser() user: User, @Body() body: ChangeEmailDto): Promise<void> {
    await this.emailChange.request(user, body.email, body.currentPassword);
  }
}
