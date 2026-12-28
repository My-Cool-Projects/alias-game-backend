import { Module } from '@nestjs/common';

import { AuthModule } from '../auth/auth.module.js';
import { GameGateway } from './game.gateway.js';

@Module({
  // ActiveSessionService: sessions that end close their sockets.
  imports: [AuthModule],
  providers: [GameGateway],
})
export class GameModule {}
