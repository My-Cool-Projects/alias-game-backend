import { Module } from '@nestjs/common';

import { AuthModule } from '../auth/auth.module.js';
import { RoomsModule } from '../rooms/rooms.module.js';
import { GameGateway } from './game.gateway.js';
import { LobbyGateway } from './lobby.gateway.js';

@Module({
  // ActiveSessionService: sessions that end close their sockets.
  // RoomsService: the lobby rules and the changes passed on to the sockets.
  imports: [AuthModule, RoomsModule],
  providers: [GameGateway, LobbyGateway],
})
export class GameModule {}
