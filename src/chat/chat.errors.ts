import { HttpException, HttpStatus } from '@nestjs/common';

import { CHAT_ERROR_CODES } from './chat.constants.js';

/**
 * The user sent more messages than CHAT_RATE_LIMIT allows: none is taken
 * until the window ends, in `retryAfterMs`.
 */
export const chatRateLimited = (retryAfterMs: number) =>
  new HttpException(
    { message: 'Too many messages, try again later', details: { retryAfterMs } },
    HttpStatus.TOO_MANY_REQUESTS,
    { errorCode: CHAT_ERROR_CODES.rateLimited },
  );
