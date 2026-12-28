import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { RoomPlayer } from '../rooms/room-player.entity.js';
import { ChatRepository } from './chat.repository.js';
import { ChatService } from './chat.service.js';
import { Message } from './message.entity.js';

/**
 * The rooms' chat: its messages and its rate limit. The game channel takes
 * messages and passes them on (GameModule imports this module).
 */
@Module({
  imports: [TypeOrmModule.forFeature([Message, RoomPlayer])],
  providers: [ChatRepository, ChatService],
  exports: [ChatService],
})
export class ChatModule {}
