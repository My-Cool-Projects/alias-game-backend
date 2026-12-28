import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { AuthModule } from '../auth/auth.module.js';
import { RoomsModule } from '../rooms/rooms.module.js';
import { WordsModule } from '../words/words.module.js';
import { GamePlayer } from './game-player.entity.js';
import { GameTeam } from './game-team.entity.js';
import { Game } from './game.entity.js';
import { GameGateway } from './game.gateway.js';
import { GameRepository } from './game.repository.js';
import { GameService } from './game.service.js';
import { LobbyGateway } from './lobby.gateway.js';
import { PlayGateway } from './play.gateway.js';
import { RoundWord } from './round-word.entity.js';
import { Round } from './round.entity.js';
import { ScoreEvent } from './score-event.entity.js';

@Module({
  imports: [
    TypeOrmModule.forFeature([Game, GameTeam, GamePlayer, Round, RoundWord, ScoreEvent]),
    // ActiveSessionService: sessions that end close their sockets.
    // RoomsService: the lobby rules and the changes passed on to the sockets.
    // GamePoolService: the words of a game.
    AuthModule,
    RoomsModule,
    WordsModule,
  ],
  providers: [GameGateway, LobbyGateway, PlayGateway, GameRepository, GameService],
})
export class GameModule {}
