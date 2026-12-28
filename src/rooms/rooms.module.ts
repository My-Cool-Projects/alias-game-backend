import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { Word } from '../words/word.entity.js';
import { MeRoomController } from './me-room.controller.js';
import { RoomPlayer } from './room-player.entity.js';
import { Room } from './room.entity.js';
import { RoomsController } from './rooms.controller.js';
import { RoomsRepository } from './rooms.repository.js';
import { RoomsService } from './rooms.service.js';

/** Rooms: the lobby, its players and teams. */
@Module({
  // Word: whether a theme has words to play, without depending on WordsModule.
  imports: [TypeOrmModule.forFeature([Room, RoomPlayer, Word])],
  controllers: [RoomsController, MeRoomController],
  providers: [RoomsRepository, RoomsService],
  // The game channel: lobby events and the changes it passes on.
  exports: [RoomsService],
})
export class RoomsModule {}
