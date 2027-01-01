import type { Namespace, RemoteSocket } from 'socket.io';

import { userRoom } from './game.constants.js';

/**
 * The open sockets of these users on every instance, by their user rooms,
 * which a socket is in from its handshake.
 *
 * The adapter waits for the answer of every instance it counted. One that
 * stops between the count and the question never answers, and the reading
 * fails after REQUESTS_TIMEOUT_MS: the second try no longer counts it.
 */
export async function findSocketsOf(
  server: Namespace,
  userIds: string[],
): Promise<RemoteSocket<any, any>[]> {
  // No room at all would mean every socket.
  if (userIds.length === 0) return [];
  const read = () => server.in(userIds.map(userRoom)).fetchSockets();
  try {
    return await read();
  } catch {
    return await read();
  }
}
