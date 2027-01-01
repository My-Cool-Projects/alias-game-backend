import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { AuthModule } from '../auth/auth.module.js';
import { ChatModule } from '../chat/chat.module.js';
import { RoomsModule } from '../rooms/rooms.module.js';
import { SettingsModule } from '../settings/settings.module.js';
import { StatsModule } from '../stats/stats.module.js';
import { WordsModule } from '../words/words.module.js';
import { AbandonedRooms } from './abandoned-rooms.js';
import { GamePlayer } from './game-player.entity.js';
import { GameRecovery } from './game-recovery.service.js';
import { GameTeam } from './game-team.entity.js';
import { ROUND_TIMERS_QUEUE } from './game.constants.js';
import { Game } from './game.entity.js';
import { GameGateway } from './game.gateway.js';
import { GameRepository } from './game.repository.js';
import { GameService } from './game.service.js';
import { LobbyGateway } from './lobby.gateway.js';
import { MaintenanceModeGateway } from './maintenance-mode.gateway.js';
import { PlayGateway } from './play.gateway.js';
import { RoundTimerProcessor } from './round-timer.processor.js';
import { RoundTimers } from './round-timers.js';
import { RoundWord } from './round-word.entity.js';
import { Round } from './round.entity.js';
import { ScoreEvent } from './score-event.entity.js';
import { SocketLimits } from './socket-limits.service.js';

@Module({
  imports: [
    TypeOrmModule.forFeature([Game, GameTeam, GamePlayer, Round, RoundWord, ScoreEvent]),
    BullModule.registerQueue({ name: ROUND_TIMERS_QUEUE }),
    // ActiveSessionService: sessions that end close their sockets.
    // RoomsService: the lobby rules and the changes passed on to the sockets.
    // GamePoolService: the words of a game.
    // ChatService: the chat's messages and rate limit.
    // StatsService: a finished game goes into its players' statistics.
    // MaintenanceModeService: no game starts in the maintenance mode, and sockets are warned.
    AuthModule,
    RoomsModule,
    WordsModule,
    ChatModule,
    StatsModule,
    SettingsModule,
  ],
  providers: [
    GameGateway,
    LobbyGateway,
    PlayGateway,
    MaintenanceModeGateway,
    GameRepository,
    GameService,
    GameRecovery,
    RoundTimers,
    RoundTimerProcessor,
    AbandonedRooms,
    SocketLimits,
  ],
  // For the maintenance job: lobbies nobody is online in close.
  exports: [AbandonedRooms],
})
export class GameModule {}
