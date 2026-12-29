import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';

import { EntityManager, IsNull, Not, Repository, type FindOptionsWhere } from 'typeorm';

import type { Locale } from '../common/index.js';
import { Word } from '../words/word.entity.js';
import { RoomPlayer } from './room-player.entity.js';
import { Room } from './room.entity.js';
import type {
  LobbyPlayers,
  NewRoom,
  RoomRules,
  RoomSettingsChanges,
  RoomStatus,
  TeamNumber,
} from './rooms.types.js';

/** What a change of the room needs of the row it locks. */
export interface LockedRoom extends NewRoom {
  id: string;
  ownerId: string;
  status: RoomStatus;
  /** The dictionary version the room plays. */
  createdAt: Date;
}

/**
 * Queries on rooms and their players. Methods that take an EntityManager run
 * in the caller's transaction.
 */
@Injectable()
export class RoomsRepository {
  constructor(
    @InjectRepository(Room) private readonly rooms: Repository<Room>,
    @InjectRepository(RoomPlayer) private readonly players: Repository<RoomPlayer>,
    @InjectRepository(Word) private readonly words: Repository<Word>,
  ) {}

  /**
   * An open room (not closed) with its theme titles and its players, in the
   * order they joined; null when there is none.
   */
  async findOpen(where: { code: string } | { id: string }): Promise<Room | null> {
    return await this.rooms.findOne({
      where: { ...where, status: Not<RoomStatus>('closed') } as FindOptionsWhere<Room>,
      relations: { theme: { translations: true }, players: { user: true } },
      // Of the users, the nickname only: other players see it.
      select: {
        id: true,
        code: true,
        ownerId: true,
        language: true,
        roundSeconds: true,
        targetScore: true,
        rules: true,
        status: true,
        version: true,
        createdAt: true,
        theme: { id: true, code: true, translations: { themeId: true, locale: true, title: true } },
        players: {
          roomId: true,
          userId: true,
          teamNo: true,
          joinedAt: true,
          user: { id: true, nickname: true },
        },
      },
      order: { players: { joinedAt: 'ASC', userId: 'ASC' } },
    });
  }

  /** The id of the room the user is in, or null. */
  async findRoomIdOfUser(userId: string): Promise<string | null> {
    const player = await this.players.findOne({ select: { roomId: true }, where: { userId } });
    return player?.roomId ?? null;
  }

  /** The code of the room the user is in, or null; a room with players is open. */
  async findRoomCodeOfUser(userId: string): Promise<string | null> {
    const player = await this.players.findOne({
      select: { roomId: true, userId: true, room: { id: true, code: true } },
      where: { userId },
      relations: { room: true },
    });
    return player?.room?.code ?? null;
  }

  /**
   * Whether new rooms can play the theme in the language: it is active and has
   * live words there.
   */
  async isThemePlayable(themeId: number, language: Locale): Promise<boolean> {
    return await this.words.exists({
      where: { themeId, language, retiredAt: IsNull(), theme: { isActive: true } },
    });
  }

  /** Inserts the room; a taken code fails with a unique violation. */
  async insert(
    manager: EntityManager,
    room: NewRoom & { code: string; ownerId: string; rules: RoomRules },
  ): Promise<string> {
    const { identifiers } = await manager.getRepository(Room).insert(room);
    return (identifiers[0] as { id: string }).id;
  }

  /**
   * The open room with this code, locked until the transaction ends, so joins
   * and leaves of one room run one after another; null when there is none.
   */
  async lockOpenByCode(manager: EntityManager, code: string): Promise<LockedRoom | null> {
    return await manager.getRepository(Room).findOne({
      select: {
        id: true,
        ownerId: true,
        status: true,
        language: true,
        themeId: true,
        roundSeconds: true,
        targetScore: true,
        createdAt: true,
      },
      where: { code, status: Not<RoomStatus>('closed') },
      lock: { mode: 'pessimistic_write' },
    });
  }

  async isPlayer(manager: EntityManager, roomId: string, userId: string): Promise<boolean> {
    return await manager.getRepository(RoomPlayer).exists({ where: { roomId, userId } });
  }

  /** The player of the room, with their team; null when the user is not in it. */
  async findPlayer(
    manager: EntityManager,
    roomId: string,
    userId: string,
  ): Promise<{ teamNo: TeamNumber | null } | null> {
    return await manager
      .getRepository(RoomPlayer)
      .findOne({ select: { teamNo: true }, where: { roomId, userId } });
  }

  /** The players of the room with their teams, NULL for who has none. */
  async listPlayers(
    manager: EntityManager,
    roomId: string,
  ): Promise<{ userId: string; teamNo: TeamNumber | null }[]> {
    return await manager.getRepository(RoomPlayer).find({
      select: { userId: true, teamNo: true },
      where: { roomId },
      order: { joinedAt: 'ASC', userId: 'ASC' },
    });
  }

  async countPlayers(manager: EntityManager, roomId: string): Promise<number> {
    return await manager.getRepository(RoomPlayer).count({ where: { roomId } });
  }

  async countTeam(manager: EntityManager, roomId: string, teamNo: TeamNumber): Promise<number> {
    return await manager.getRepository(RoomPlayer).count({ where: { roomId, teamNo } });
  }

  async setTeam(
    manager: EntityManager,
    roomId: string,
    userId: string,
    teamNo: TeamNumber,
  ): Promise<void> {
    await manager.getRepository(RoomPlayer).update({ roomId, userId }, { teamNo });
  }

  /** A user in another room fails with a unique violation (roomPlayersUserUq). */
  async insertPlayer(
    manager: EntityManager,
    roomId: string,
    userId: string,
    teamNo: TeamNumber | null = null,
  ): Promise<void> {
    await manager.getRepository(RoomPlayer).insert({ roomId, userId, teamNo });
  }

  /** The user's team in the room's running game; null when they do not play it. */
  async findRunningGameTeam(
    manager: EntityManager,
    roomId: string,
    userId: string,
  ): Promise<TeamNumber | null> {
    // Raw: the game module builds on this one, not the other way round.
    const rows = (await manager.query(
      `SELECT p."teamNo" FROM "game_players" p
       JOIN "games" g ON g."id" = p."gameId"
       WHERE g."roomId" = $1 AND g."status" IN ('active', 'paused') AND p."userId" = $2`,
      [roomId, userId],
    )) as { teamNo: TeamNumber }[];
    return rows[0]?.teamNo ?? null;
  }

  /** The room's game ended: back to its lobby, unless it closed meanwhile; false then. */
  async endPlaying(manager: EntityManager, roomId: string): Promise<boolean> {
    const { affected } = await manager
      .getRepository(Room)
      .update({ id: roomId, status: 'playing' }, { status: 'lobby' });
    return affected === 1;
  }

  /** False when the user is not in the room. */
  async deletePlayer(manager: EntityManager, roomId: string, userId: string): Promise<boolean> {
    const { affected } = await manager.getRepository(RoomPlayer).delete({ roomId, userId });
    return affected === 1;
  }

  /** The player who joined first, the next host; null in an empty room. */
  async findFirstPlayer(manager: EntityManager, roomId: string): Promise<string | null> {
    const player = await manager.getRepository(RoomPlayer).findOne({
      select: { userId: true },
      where: { roomId },
      order: { joinedAt: 'ASC', userId: 'ASC' },
    });
    return player?.userId ?? null;
  }

  async setOwner(manager: EntityManager, roomId: string, ownerId: string): Promise<void> {
    await manager.getRepository(Room).update({ id: roomId }, { ownerId });
  }

  async updateSettings(
    manager: EntityManager,
    roomId: string,
    changes: RoomSettingsChanges,
  ): Promise<void> {
    await manager.getRepository(Room).update({ id: roomId }, changes);
  }

  /** Out of the lobby, or back: the room is not waiting to be found abandoned. */
  async setStatus(manager: EntityManager, roomId: string, status: RoomStatus): Promise<void> {
    await manager.getRepository(Room).update({ id: roomId }, { status, emptySince: null });
  }

  /** Marks a change players see; in the transaction of the change. */
  async bumpVersion(manager: EntityManager, roomId: string): Promise<void> {
    await manager.getRepository(Room).increment({ id: roomId }, 'version', 1);
  }

  /** Every lobby with the ids of its players. */
  async findLobbies(): Promise<LobbyPlayers[]> {
    return (await this.rooms.manager.query(
      `SELECT r."id", r."code",
         coalesce(array_agg(p."userId"::text) FILTER (WHERE p."userId" IS NOT NULL), '{}')
           AS "playerIds"
       FROM "rooms" r LEFT JOIN "room_players" p ON p."roomId" = r."id"
       WHERE r."status" = 'lobby'
       GROUP BY r."id"`,
    )) as LobbyPlayers[];
  }

  /** The lobbies were found with nobody online: from now, unless they already were. */
  async markEmpty(roomIds: string[]): Promise<void> {
    if (roomIds.length === 0) return;
    await this.rooms.manager.query(
      `UPDATE "rooms" SET "emptySince" = now()
       WHERE "id" = ANY($1::uuid[]) AND "status" = 'lobby' AND "emptySince" IS NULL`,
      [roomIds],
    );
  }

  /** Someone is online in the rooms, or joined them: they are not empty. */
  async markOccupied(
    roomIds: string[],
    manager: EntityManager = this.rooms.manager,
  ): Promise<void> {
    if (roomIds.length === 0) return;
    await manager.query(
      `UPDATE "rooms" SET "emptySince" = NULL
       WHERE "id" = ANY($1::uuid[]) AND "emptySince" IS NOT NULL`,
      [roomIds],
    );
  }

  /** The lobbies empty for at least `afterMs`. */
  async findAbandoned(afterMs: number): Promise<{ id: string; code: string }[]> {
    return (await this.rooms.manager.query(
      `SELECT "id", "code" FROM "rooms"
       WHERE "status" = 'lobby' AND "emptySince" <= now() - $1 * interval '1 millisecond'`,
      [afterMs],
    )) as { id: string; code: string }[];
  }

  /**
   * Locks the room if it is still a lobby empty for at least `afterMs`: a
   * player may have joined, or a game started, since it was found.
   */
  async lockAbandoned(manager: EntityManager, roomId: string, afterMs: number): Promise<boolean> {
    const rows = (await manager.query(
      `SELECT 1 FROM "rooms"
       WHERE "id" = $1 AND "status" = 'lobby' AND "emptySince" <= now() - $2 * interval '1 millisecond'
       FOR UPDATE`,
      [roomId, afterMs],
    )) as unknown[];
    return rows.length === 1;
  }

  /** Takes every player out of the room. */
  async deletePlayers(manager: EntityManager, roomId: string): Promise<void> {
    await manager.getRepository(RoomPlayer).delete({ roomId });
  }

  /** Closes the room at the database's time; its code stays taken. */
  async close(manager: EntityManager, roomId: string): Promise<void> {
    await manager
      .getRepository(Room)
      .update({ id: roomId }, { status: 'closed', closedAt: () => 'now()', emptySince: null });
  }
}
