import { HttpException, HttpStatus } from '@nestjs/common';

import { ErrorCode } from '../enums/error-code.enum.js';

/** The message of every 429, from the rate limit guard and from services alike. */
export const TOO_MANY_REQUESTS_MESSAGE = 'Too many requests, try again later';

/**
 * A 429 a service throws for a limit of its own (e.g. failed sign-ins of one
 * email). ApiExceptionFilter sets `Retry-After` from it, as the guard does.
 */
export class TooManyRequestsException extends HttpException {
  constructor(readonly retryAfterSeconds: number) {
    super(TOO_MANY_REQUESTS_MESSAGE, HttpStatus.TOO_MANY_REQUESTS, {
      errorCode: ErrorCode.TOO_MANY_REQUESTS,
    });
  }
}
