import { UnauthorizedException } from '@nestjs/common';

import type { GameSocketData } from './game.types.js';

/** The user of a game socket, set at the handshake; undefined before it. */
export function userIdOf(socket: { data: unknown }): string | undefined {
  return (socket.data as GameSocketData).session?.userId;
}

/** The handshake set the session; a socket without one never gets to an event. */
export function requireUserId(socket: { data: unknown }): string {
  const userId = userIdOf(socket);
  if (!userId) throw new UnauthorizedException();
  return userId;
}
