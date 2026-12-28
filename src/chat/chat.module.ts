import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { Message } from './message.entity.js';

/** The rooms' chat: its messages (sprint 5). */
@Module({
  imports: [TypeOrmModule.forFeature([Message])],
})
export class ChatModule {}
