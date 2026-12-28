import { WsAuthenticator } from '@nestjs/authentication';
import { Logger, type OnModuleDestroy } from '@nestjs/common';
import { WebSocketGateway, WebSocketServer, type OnGatewayInit } from '@nestjs/websockets';

import type { Subscription } from 'rxjs';
import type { ExtendedError, Namespace, Socket } from 'socket.io';

import { ActiveSessionService } from '../auth/active-session.service.js';
import type { SessionRevocation, SocketSession } from '../auth/auth.types.js';
import type { User } from '../users/user.entity.js';
import {
  GAME_NAMESPACE,
  HANDSHAKE_UNAUTHORIZED,
  SERVER_EVENTS,
  sessionRoom,
  userRoom,
} from './game.constants.js';
import type { GameSocketData } from './game.types.js';

/**
 * Real-time game channel. Transport, Origin check and the Redis adapter come
 * from RedisIoAdapter.
 *
 * Only signed-in users connect: the handshake carries the access token
 * (`auth.token`), checked once. Each event is then checked against the
 * session the socket opened with (AccessTokenAuth), and a session that ends
 * closes its sockets on every instance (`session:revoked`, then disconnect).
 */
@WebSocketGateway({ namespace: GAME_NAMESPACE })
export class GameGateway implements OnGatewayInit<Namespace>, OnModuleDestroy {
  private readonly logger = new Logger(GameGateway.name);
  private revocations: Subscription | undefined;

  @WebSocketServer()
  server!: Namespace;

  constructor(
    private readonly wsAuth: WsAuthenticator,
    private readonly sessions: ActiveSessionService,
  ) {}

  afterInit(namespace: Namespace): void {
    namespace.use((socket, next) => {
      void this.authenticate(socket).then(next);
    });
    this.revocations = this.sessions.revoked$.subscribe((revocation) => this.revoke(revocation));
  }

  onModuleDestroy(): void {
    this.revocations?.unsubscribe();
  }

  /** Handshake middleware: undefined lets the socket in, an error refuses it with `connect_error`. */
  private async authenticate(socket: Socket): Promise<ExtendedError | undefined> {
    try {
      // Never throws: a store outage is logged and gives null, like a bad token.
      const result = await this.wsAuth.authenticateConnection(socket, undefined, {
        required: false,
      });
      const sid = (result?.session as { sid?: unknown } | undefined)?.sid;
      if (!result || typeof sid !== 'string') return unauthorized();

      const session: SocketSession = { userId: (result.user as User).id, sid };
      (socket.data as GameSocketData).session = session;
      await socket.join([userRoom(session.userId), sessionRoom(sid)]);
      // A session that ended between the token check and the join was revoked
      // before this socket was in its rooms: check it once more.
      await this.sessions.assertCurrent(session.userId, sid);
      return undefined;
    } catch {
      return unauthorized();
    }
  }

  /** Tells the sockets of an ended session, then closes them, on every instance. */
  private revoke({ userId, code, kept }: SessionRevocation): void {
    let sockets = this.server.in(userRoom(userId));
    if (kept) sockets = sockets.except(sessionRoom(kept));
    sockets.emit(SERVER_EVENTS.sessionRevoked, { code });
    sockets.disconnectSockets(true);
    this.logger.debug(`Closed the sockets of an ended session of user ${userId} (${code})`);
  }
}

function unauthorized(): ExtendedError {
  const error: ExtendedError = new Error(HANDSHAKE_UNAUTHORIZED);
  error.data = { code: HANDSHAKE_UNAUTHORIZED };
  return error;
}
