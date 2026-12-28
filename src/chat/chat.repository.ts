import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';

import type { EntityManager, Repository } from 'typeorm';

import { sqlStringList } from '../common/index.js';
import { RUNNING_GAME_STATUSES } from '../game/game.constants.js';
import { RoomPlayer } from '../rooms/room-player.entity.js';
import type { MessageKind, NewMessage } from './chat.types.js';
import { Message } from './message.entity.js';

/** A message as the history reads it, with the number of its round. */
export interface HistoryRow {
  id: string;
  clientId: string;
  userId: string;
  kind: MessageKind;
  body: string;
  number: number | null;
  createdAt: Date;
}

/**
 * Where the history of a room starts: the start of its running game, else
 * the end of its last game; -infinity for a room that played none. A
 * message counts only after it: the answer that ends a game is stored in the
 * transaction that ends it, at the same now().
 */
const HISTORY_START = `COALESCE((
  SELECT CASE WHEN "game"."status" IN (${sqlStringList(RUNNING_GAME_STATUSES)})
    THEN "game"."startedAt" ELSE "game"."finishedAt" END
  FROM "games" "game"
  WHERE "game"."roomId" = "message"."roomId"
  ORDER BY "game"."startedAt" DESC
  LIMIT 1
), '-infinity'::timestamptz)`;

/** The chat's queries. */
@Injectable()
export class ChatRepository {
  constructor(
    @InjectRepository(RoomPlayer) private readonly players: Repository<RoomPlayer>,
    @InjectRepository(Message) private readonly messages: Repository<Message>,
  ) {}

  /**
   * The latest `limit` messages of the room with this code since its history
   * starts (HISTORY_START), newest first: the room's index on (roomId, id)
   * is read backwards.
   */
  async findLatest(code: string, limit: number): Promise<HistoryRow[]> {
    return await this.messages
      .createQueryBuilder('message')
      .innerJoin('message.room', 'room')
      .leftJoin('message.round', 'round')
      .select('message.id', 'id')
      .addSelect('message.clientId', 'clientId')
      .addSelect('message.userId', 'userId')
      .addSelect('message.kind', 'kind')
      .addSelect('message.body', 'body')
      .addSelect('round.number', 'number')
      .addSelect('message.createdAt', 'createdAt')
      .where('room.code = :code', { code })
      .andWhere(`message.createdAt > ${HISTORY_START}`)
      .orderBy('message.id', 'DESC')
      .limit(limit)
      .getRawMany<HistoryRow>();
  }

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
