import { WsAuthenticator } from '@nestjs/authentication';
import { Logger, type OnModuleDestroy } from '@nestjs/common';
import { WebSocketGateway, WebSocketServer, type OnGatewayInit } from '@nestjs/websockets';

import type { Subscription } from 'rxjs';
import type { ExtendedError, Namespace, Socket } from 'socket.io';

import { ActiveSessionService } from '../auth/active-session.service.js';
import type { SessionRevocation, SocketSession } from '../auth/auth.types.js';
import type { User } from '../users/user.entity.js';
import {
  CLIENT_VERSION_MAX_LENGTH,
  GAME_NAMESPACE,
  HANDSHAKE_ERRORS,
  MIN_PROTOCOL_VERSION,
  PROTOCOL_VERSION,
  SERVER_EVENTS,
  sessionRoom,
  userRoom,
} from './game.constants.js';
import type { GameSocketData } from './game.types.js';
import { SocketLimits } from './socket-limits.service.js';

/**
 * Real-time game channel. Transport, Origin check and the Redis adapter come
 * from RedisIoAdapter.
 *
 * Only signed-in users of a protocol it serves connect: the handshake carries
 * the protocol version (`auth.protocolVersion`) and the access token
 * (`auth.token`), checked once. Each event is then checked against the
 * session the socket opened with (AccessTokenAuth), and a session that ends
 * closes its sockets on every instance (`session:revoked`, then disconnect).
 * How many sockets and events a user may have is limited (SocketLimits).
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
    private readonly limits: SocketLimits,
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
    // First: an outdated client must update, a new token would not help it.
    const protocolRefusal = checkProtocol(socket.handshake.auth);
    if (protocolRefusal) return protocolRefusal;
    try {
      // Never throws: a store outage is logged and gives null, like a bad token.
      const result = await this.wsAuth.authenticateConnection(socket, undefined, {
        required: false,
      });
      const sid = (result?.session as { sid?: unknown } | undefined)?.sid;
      if (!result || typeof sid !== 'string') return unauthorized();

      const session: SocketSession = { userId: (result.user as User).id, sid };
      if (!(await this.limits.admit(socket, session.userId))) {
        return refusal(HANDSHAKE_ERRORS.tooManyConnections);
      }
      this.limits.limitEvents(socket, session.userId);
      (socket.data as GameSocketData).session = session;
      await socket.join([userRoom(session.userId), sessionRoom(sid)]);
      // A session that ended between the token check and the join was revoked
      // before this socket was in its rooms: check it once more.
      await this.sessions.assertCurrent(session.userId, sid);
      this.logger.debug(
        `User ${session.userId} connected, client ${clientVersionOf(socket.handshake.auth)}`,
      );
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

function refusal(code: string, data: Record<string, unknown> = {}): ExtendedError {
  const error: ExtendedError = new Error(code);
  error.data = { code, ...data };
  return error;
}

function unauthorized(): ExtendedError {
  return refusal(HANDSHAKE_ERRORS.unauthorized);
}

/**
 * Refuses a client whose protocol this server does not serve: none or an
 * older one than MIN_PROTOCOL_VERSION (UPDATE_REQUIRED), or a newer one than
 * PROTOCOL_VERSION (UNSUPPORTED_PROTOCOL). The data tells the client the
 * versions the server serves.
 */
function checkProtocol(auth: Record<string, unknown>): ExtendedError | undefined {
  const version = auth.protocolVersion;
  const served = { minProtocolVersion: MIN_PROTOCOL_VERSION, protocolVersion: PROTOCOL_VERSION };
  if (typeof version !== 'number' || !Number.isInteger(version) || version < MIN_PROTOCOL_VERSION) {
    return refusal(HANDSHAKE_ERRORS.updateRequired, served);
  }
  if (version > PROTOCOL_VERSION) return refusal(HANDSHAKE_ERRORS.unsupportedProtocol, served);
  return undefined;
}

/** `auth.clientVersion` for the logs: a string, cut short; `unknown` otherwise. */
function clientVersionOf(auth: Record<string, unknown>): string {
  const version = auth.clientVersion;
  return typeof version === 'string' && version.length > 0
    ? JSON.stringify(version.slice(0, CLIENT_VERSION_MAX_LENGTH))
    : 'unknown';
}
