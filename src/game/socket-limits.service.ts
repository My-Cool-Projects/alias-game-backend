import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import type { Redis } from 'ioredis';
import type { Socket } from 'socket.io';

import { ErrorCode } from '../common/index.js';
import type { AppConfig } from '../config/config.types.js';
import { REDIS_CLIENT } from '../redis/redis.module.js';
import { hitWindow } from '../throttling/fixed-window.js';
import { EXCEPTION_EVENT } from './game-ack.filter.js';
import {
  SOCKET_ENTRY_TTL_MS,
  SOCKET_EVENT_LIMIT,
  socketEventsKey,
  SOCKETS_PER_USER,
  userSocketsKey,
} from './game.constants.js';
import type { GameRefusal } from './game.types.js';

// The user's open sockets, each with the time its entry expires, by the clock
// of Redis. Atomic: of handshakes at the same moment, on any instance, no more
// than the limit get in.
const ADMIT_SCRIPT = `
local time = redis.call('TIME')
local now = time[1] * 1000 + math.floor(time[2] / 1000)
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now)
if redis.call('ZCARD', KEYS[1]) >= tonumber(ARGV[3]) then
  return 0
end
redis.call('ZADD', KEYS[1], now + ARGV[2], ARGV[1])
redis.call('PEXPIRE', KEYS[1], ARGV[2])
return 1
`;

// Adds the entry again if it is gone, e.g. with the data of Redis.
const KEEP_SCRIPT = `
local time = redis.call('TIME')
local now = time[1] * 1000 + math.floor(time[2] / 1000)
redis.call('ZADD', KEYS[1], now + ARGV[2], ARGV[1])
redis.call('PEXPIRE', KEYS[1], ARGV[2])
`;

/**
 * Limits of a signed-in user on the game channel, over all instances: how
 * many sockets they have open and how many events they send. Off with
 * THROTTLE_ENABLED. The chat has a stricter limit of its own (ChatService).
 */
@Injectable()
export class SocketLimits {
  private readonly logger = new Logger(SocketLimits.name);
  private readonly limited: boolean;

  constructor(
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    @Inject(ConfigService) config: AppConfig,
  ) {
    this.limited = config.get('THROTTLE_ENABLED', { infer: true });
  }

  /**
   * Takes one of the user's SOCKETS_PER_USER places for the socket; false
   * when none is free. The place is free again once the socket goes. It is
   * renewed at every heartbeat of the connection, so the sockets of an
   * instance that crashed give theirs back after SOCKET_ENTRY_TTL_MS.
   */
  async admit(socket: Socket, userId: string): Promise<boolean> {
    if (!this.limited) return true;
    const key = userSocketsKey(userId);
    const { conn, id } = socket;

    const keep = () => {
      this.redis
        .eval(KEEP_SCRIPT, 1, key, id, SOCKET_ENTRY_TTL_MS)
        .catch((error: unknown) => this.logger.error('Could not renew a socket entry', error));
    };
    const release = () => {
      conn.off('heartbeat', keep);
      conn.off('close', release);
      // Lost (e.g. at the shutdown), it expires by itself.
      this.redis.zrem(key, id).catch(() => undefined);
    };
    // A handshake cut short has no `disconnect`, only the connection's `close`.
    socket.once('disconnect', release);
    conn.once('close', release);

    const admitted = await this.redis.eval(
      ADMIT_SCRIPT,
      1,
      key,
      id,
      SOCKET_ENTRY_TTL_MS,
      SOCKETS_PER_USER,
    );
    if (admitted !== 1) {
      this.logger.warn(`User ${userId} has ${SOCKETS_PER_USER} sockets open: refused another`);
      return false;
    }
    if (conn.readyState === 'open') conn.on('heartbeat', keep);
    else release();
    return true;
  }

  /**
   * Counts every event of the socket for its user, unknown ones too, before
   * anything else is done for it: the session check alone reads Redis and
   * PostgreSQL. Over SOCKET_EVENT_LIMIT, TOO_MANY_REQUESTS until the window ends.
   */
  limitEvents(socket: Socket, userId: string): void {
    if (!this.limited) return;
    let refusedUntil = 0;
    socket.use((event, next) => {
      // A flood costs Redis nothing once it is over the limit.
      const left = refusedUntil - Date.now();
      if (left > 0) {
        refuse(socket, event, left);
        return;
      }
      hitWindow(this.redis, socketEventsKey(userId), SOCKET_EVENT_LIMIT.ttlMs).then(
        ({ hits, msToReset }) => {
          if (hits <= SOCKET_EVENT_LIMIT.limit) {
            next();
            return;
          }
          if (hits === SOCKET_EVENT_LIMIT.limit + 1) {
            this.logger.warn(`User ${userId} sends too many socket events`);
          }
          refusedUntil = Date.now() + msToReset;
          refuse(socket, event, msToReset);
        },
        // Without Redis the session check refuses the event and logs why.
        () => next(),
      );
    });
  }
}

/** Answers as GameAckFilter does: in the acknowledgement, else as an `exception` event. */
function refuse(socket: Socket, event: unknown[], retryAfterMs: number): void {
  const refusal: GameRefusal = {
    ok: false,
    code: ErrorCode.TOO_MANY_REQUESTS,
    details: { retryAfterMs },
  };
  const ack = event.at(-1);
  if (typeof ack === 'function') (ack as (response: GameRefusal) => void)(refusal);
  else socket.emit(EXCEPTION_EVENT, refusal);
}
