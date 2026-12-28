import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';

import type { EntityManager, Repository } from 'typeorm';

import { RoomPlayer } from '../rooms/room-player.entity.js';
import type { NewMessage } from './chat.types.js';
import { Message } from './message.entity.js';

/** The chat's queries. */
@Injectable()
export class ChatRepository {
  constructor(@InjectRepository(RoomPlayer) private readonly players: Repository<RoomPlayer>) {}

  /** The id of the room with this code, if the user is one of its players. */
  async findRoomIdOfPlayer(userId: string, code: string): Promise<string | null> {
    const player = await this.players.findOne({
      select: { roomId: true, userId: true },
      where: { userId, room: { code } },
      relations: { room: true },
    });
    return player?.roomId ?? null;
  }

  /**
   * Stores a message; null when the user sent one with this clientId before
   * (the unique index decides, so two sends at once store one).
   */
  async insert(
    manager: EntityManager,
    { roomId, round, userId, clientId, kind, text }: NewMessage,
  ): Promise<Pick<Message, 'id' | 'createdAt'> | null> {
    const result = await manager
      .createQueryBuilder()
      .insert()
      .into(Message)
      .values({ roomId, roundId: round?.id ?? null, userId, clientId, kind, body: text })
      .orIgnore()
      .returning(['id', 'createdAt'])
      .execute();
    const [row] = result.raw as Pick<Message, 'id' | 'createdAt'>[];
    return row ?? null;
  }
}
