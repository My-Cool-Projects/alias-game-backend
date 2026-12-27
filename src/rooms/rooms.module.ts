import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { RoomPlayer } from './room-player.entity.js';
import { Room } from './room.entity.js';

/** Rooms: the lobby, its players and teams. */
@Module({
  imports: [TypeOrmModule.forFeature([Room, RoomPlayer])],
})
export class RoomsModule {}
