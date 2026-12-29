import { Injectable, Logger } from '@nestjs/common';

import { RoomsService } from '../rooms/rooms.service.js';
import { userRoom } from './game.constants.js';
import { GameGateway } from './game.gateway.js';
import { userIdOf } from './socket-user.js';

/**
 * Finds the lobbies none of whose players is online and closes those that
 * stayed so (RoomsService.closeAbandoned), for the maintenance job. Who is
 * online comes from the sockets of every live instance: an instance that
 * died took its sockets with it. When an instance does not answer, the
 * reading fails and nothing is marked or closed.
 */
@Injectable()
export class AbandonedRooms {
  private readonly logger = new Logger(AbandonedRooms.name);

  constructor(
    private readonly rooms: RoomsService,
    private readonly gateway: GameGateway,
  ) {}

  /** The codes of the rooms it closed. */
  async closeAbandoned(): Promise<string[]> {
    const lobbies = await this.rooms.findLobbies();
    if (lobbies.length === 0) return [];
    const playerIds = lobbies.flatMap((lobby) => lobby.playerIds);
    const sockets =
      playerIds.length === 0
        ? []
        : await this.gateway.server.in(playerIds.map(userRoom)).fetchSockets();
    const online = new Set(sockets.map(userIdOf).filter((id) => id !== undefined));
    const closed = await this.rooms.closeAbandoned(lobbies, online);
    if (closed.length > 0) {
      this.logger.log(`Closed ${closed.length} abandoned lobbies: ${closed.join(', ')}`);
    }
    return closed;
  }
}
