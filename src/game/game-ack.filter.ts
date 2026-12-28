import {
  Catch,
  HttpException,
  IntrinsicException,
  Logger,
  type ArgumentsHost,
  type ExceptionFilter,
} from '@nestjs/common';
import { WsException } from '@nestjs/websockets';

import type { Socket } from 'socket.io';

import { codeOfStatus, ErrorCode, httpExceptionBody } from '../common/index.js';
import type { GameRefusal } from './game.types.js';

/** Where a refusal goes when the client sent the event without an acknowledgement. */
export const EXCEPTION_EVENT = 'exception';

/**
 * Answers a refused event in its acknowledgement: `{ ok: false, code, details? }`,
 * with the code REST would answer: of an HttpException (ROOM_FULL,
 * VALIDATION_FAILED...) or of the WsException the authentication guard
 * refuses with (SESSION_ENDED...). Without an acknowledgement, the socket
 * gets the same body as an `exception` event. Anything else is
 * INTERNAL_ERROR; it and 5xx HttpExceptions are logged with their message
 * and stack only.
 */
@Catch()
export class GameAckFilter implements ExceptionFilter {
  private readonly logger = new Logger('GameExceptionsHandler');

  catch(exception: unknown, host: ArgumentsHost): void {
    const refusal = this.refusalOf(exception);
    // The arguments of a socket event: socket, data, acknowledgement, pattern.
    const ack: unknown = host.getArgByIndex(2);
    if (typeof ack === 'function') {
      (ack as (response: GameRefusal) => void)(refusal);
      return;
    }
    host.switchToWs().getClient<Socket>().emit(EXCEPTION_EVENT, refusal);
  }

  private refusalOf(exception: unknown): GameRefusal {
    if (exception instanceof HttpException) {
      if (exception.getStatus() >= 500) this.logUnknown(exception);
      const { code, details } = httpExceptionBody(exception);
      return { ok: false, code, ...(details !== undefined && { details }) };
    }
    if (exception instanceof WsException) return this.refusalOfWsException(exception);
    this.logUnknown(exception);
    return { ok: false, code: ErrorCode.INTERNAL_ERROR };
  }

  /**
   * The authentication guard refuses a message with a WsException of
   * `{ statusCode, errorCode?, details? }` (SESSION_ENDED, SESSION_REPLACED).
   */
  private refusalOfWsException(exception: WsException): GameRefusal {
    const error = exception.getError();
    if (typeof error !== 'object' || error === null || error instanceof Error) {
      this.logUnknown(exception);
      return { ok: false, code: ErrorCode.INTERNAL_ERROR };
    }
    const { statusCode, errorCode, details } = error as Record<string, unknown>;
    const code =
      typeof errorCode === 'string'
        ? errorCode.toUpperCase()
        : codeOfStatus(typeof statusCode === 'number' ? statusCode : 500);
    return { ok: false, code, ...(details !== undefined && { details }) };
  }

  private logUnknown(exception: unknown): void {
    if (exception instanceof IntrinsicException) return;
    if (exception instanceof Error) {
      this.logger.error(`${exception.name}: ${exception.message}`, exception.stack);
    } else {
      this.logger.error(`Non-error value thrown: ${typeof exception}`);
    }
  }
}
