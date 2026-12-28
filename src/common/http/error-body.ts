import { STATUS_CODES } from 'node:http';

import { HttpStatus, type HttpException } from '@nestjs/common';

import { ErrorCode } from '../enums/error-code.enum.js';
import type { ErrorResponseBody } from '../types/http.types.js';

/** The code of an error that sets none, by HTTP status. */
const CODE_BY_STATUS: Partial<Record<number, ErrorCode>> = {
  [HttpStatus.BAD_REQUEST]: ErrorCode.BAD_REQUEST,
  [HttpStatus.UNAUTHORIZED]: ErrorCode.UNAUTHORIZED,
  [HttpStatus.FORBIDDEN]: ErrorCode.FORBIDDEN,
  [HttpStatus.NOT_FOUND]: ErrorCode.NOT_FOUND,
  [HttpStatus.CONFLICT]: ErrorCode.CONFLICT,
  [HttpStatus.PAYLOAD_TOO_LARGE]: ErrorCode.PAYLOAD_TOO_LARGE,
  [HttpStatus.UNSUPPORTED_MEDIA_TYPE]: ErrorCode.UNSUPPORTED_MEDIA_TYPE,
  [HttpStatus.TOO_MANY_REQUESTS]: ErrorCode.TOO_MANY_REQUESTS,
  [HttpStatus.SERVICE_UNAVAILABLE]: ErrorCode.SERVICE_UNAVAILABLE,
};

/** The code of an error that sets none: by its status, else BAD_REQUEST or INTERNAL_ERROR. */
export function codeOfStatus(statusCode: number): ErrorCode {
  return (
    CODE_BY_STATUS[statusCode] ??
    (statusCode >= 500 ? ErrorCode.INTERNAL_ERROR : ErrorCode.BAD_REQUEST)
  );
}

/**
 * The error body of an HttpException, for REST and the game socket alike:
 * `code` is its `errorCode` (`new ConflictException(message, { errorCode })`),
 * upper-cased, since packages send theirs in snake_case (@nestjs/authentication's
 * `missing_credentials`); else the code of its status. `details` comes from an
 * object body (`{ message, details }`).
 */
export function httpExceptionBody(exception: HttpException): ErrorResponseBody {
  const statusCode = exception.getStatus();
  const response = exception.getResponse();
  const fields: Record<string, unknown> = typeof response === 'object' ? { ...response } : {};
  const message = typeof response === 'string' ? response : fields.message;
  const errorCode = exception.errorCode ?? fields.errorCode;
  return {
    statusCode,
    code: typeof errorCode === 'string' ? errorCode.toUpperCase() : codeOfStatus(statusCode),
    message: typeof message === 'string' ? message : (STATUS_CODES[statusCode] ?? 'Error'),
    ...(fields.details !== undefined && { details: fields.details }),
  };
}
