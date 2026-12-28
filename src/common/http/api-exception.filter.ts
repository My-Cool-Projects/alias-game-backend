import {
  Catch,
  HttpException,
  HttpStatus,
  IntrinsicException,
  Logger,
  type ArgumentsHost,
} from '@nestjs/common';
import { BaseExceptionFilter, type HttpAdapterHost } from '@nestjs/core';

import { ErrorCode } from '../enums/error-code.enum.js';
import type { ErrorResponseBody } from '../types/http.types.js';
import { codeOfStatus, httpExceptionBody } from './error-body.js';
import { TooManyRequestsException } from './too-many-requests.exception.js';

const INTERNAL_ERROR_MESSAGE = 'Internal server error';

/**
 * Answers every HTTP error with one body: `{ statusCode, code, message, details? }`.
 *
 * - HttpException: `code` is its `errorCode` (`new ConflictException(message,
 *   { errorCode })`), upper-cased, since packages send theirs in snake_case
 *   (@nestjs/authentication's `missing_credentials`); else the code of its
 *   status. `details` comes from an object body (`{ message, details }`).
 * - Errors of Express middleware (invalid JSON, a body over the limit): the
 *   code of their status.
 * - TooManyRequestsException also sets `Retry-After` (the rate limit guard
 *   sets it on the response itself).
 * - Anything else is a 500 INTERNAL_ERROR without details, logged with its
 *   message and stack only: error objects can carry query parameters or other
 *   user data in their own fields.
 *
 * HTTP only: bind it with `app.useGlobalFilters()` (gateways keep their own).
 */
@Catch()
export class ApiExceptionFilter extends BaseExceptionFilter {
  private readonly logger = new Logger('ExceptionsHandler');

  constructor(private readonly adapterHost: HttpAdapterHost) {
    super(adapterHost.httpAdapter);
  }

  override catch(exception: unknown, host: ArgumentsHost): void {
    const { httpAdapter } = this.adapterHost;
    const response: unknown = host.switchToHttp().getResponse();
    if (httpAdapter.isHeadersSent(response)) {
      // Too late for a body: Nest's filter closes the response.
      super.catch(exception, host);
      return;
    }
    const body = this.bodyOf(exception);
    if (exception instanceof TooManyRequestsException) {
      httpAdapter.setHeader(response, 'Retry-After', String(exception.retryAfterSeconds));
    }
    httpAdapter.reply(response, body, body.statusCode);
  }

  private bodyOf(exception: unknown): ErrorResponseBody {
    if (exception instanceof HttpException) {
      return this.bodyOfHttpException(exception);
    }
    if (this.isHttpError(exception)) {
      const statusCode = exception.statusCode;
      return {
        statusCode,
        code: codeOfStatus(statusCode),
        message: this.getHttpErrorMessage(exception),
      };
    }
    this.logUnknown(exception);
    return {
      statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
      code: ErrorCode.INTERNAL_ERROR,
      message: INTERNAL_ERROR_MESSAGE,
    };
  }

  private bodyOfHttpException(exception: HttpException): ErrorResponseBody {
    if (exception.getStatus() >= 500) {
      this.logUnknown(exception);
    }
    return httpExceptionBody(exception);
  }

  private logUnknown(exception: unknown): void {
    if (exception instanceof IntrinsicException) {
      return;
    }
    if (exception instanceof Error) {
      this.logger.error(`${exception.name}: ${exception.message}`, exception.stack);
    } else {
      this.logger.error(`Non-error value thrown: ${typeof exception}`);
    }
  }
}
