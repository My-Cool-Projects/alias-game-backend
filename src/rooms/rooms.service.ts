import { Injectable } from '@nestjs/common';

import { Subject } from 'rxjs';
import { DataSource } from 'typeorm';

import {
  LOCALES,
  uniqueViolationConstraint,
  ValidationErrorCode,
  validationFailed,
} from '../common/index.js';
import { generateRoomCode } from './room-code.js';
import type { Room } from './room.entity.js';
import {
  DEFAULT_ROOM_RULES,
  ROOM_CODE_ATTEMPTS,
  ROOM_MAX_PLAYERS,
  TEAM_MAX_PLAYERS,
} from './rooms.constants.js';
import {
  alreadyInRoom,
  notInRoom,
  roomFull,
  roomInGame,
  roomNotFound,
  teamFull,
} from './rooms.errors.js';
import { RoomsRepository } from './rooms.repository.js';
import type { NewRoom, RoomChange, RoomView, TeamNumber } from './rooms.types.js';

/**
 * Rooms: creating one, joining it by code, picking a team and leaving it. A
 * user is in one room at a time, which the unique index on
 * `room_players.userId` enforces; changes of a room run under a lock on its
 * row, so the player and team counts, the host and the version stay right
 * under concurrent requests.
 */
@Injectable()
export class RoomsService {
  private readonly changes = new Subject<RoomChange>();
  /** Lobby changes, after they are committed: the game channel passes them on. */
  readonly changed$ = this.changes.asObservable();

  constructor(
    private readonly dataSource: DataSource,
    private readonly rooms: RoomsRepository,
  ) {}

  /** Creates a room with the user as its host and first player. */
  async create(userId: string, settings: NewRoom): Promise<RoomView> {
    if (!(await this.rooms.isThemePlayable(settings.themeId, settings.language))) {
      throw validationFailed([{ field: 'themeId', code: ValidationErrorCode.THEME_NOT_PLAYABLE }]);
    }

    // A taken code is found by the unique index, then another one is tried.
    for (let attempt = 1; ; attempt++) {
      try {
        const roomId = await this.dataSource.transaction(async (manager) => {
          const roomId = await this.rooms.insert(manager, {
            ...settings,
            code: generateRoomCode(),
            ownerId: userId,
            rules: { ...DEFAULT_ROOM_RULES },
          });
          await this.rooms.insertPlayer(manager, roomId, userId);
          return roomId;
        });
        return await this.view({ id: roomId });
      } catch (error) {
        const constraint = uniqueViolationConstraint(error);
        if (constraint === 'roomPlayersUserUq') throw alreadyInRoom();
        if (constraint !== 'roomsCodeUq' || attempt === ROOM_CODE_ATTEMPTS) throw error;
      }
    }
  }

  /** The open room with this code. */
  async get(code: string): Promise<RoomView> {
    return await this.view({ code });
  }

  /** The room the user is in, or null. */
  async findOfUser(userId: string): Promise<RoomView | null> {
    const roomId = await this.rooms.findRoomIdOfUser(userId);
    if (!roomId) return null;
    const room = await this.rooms.findOpen({ id: roomId });
    // Left meanwhile.
    return room && toView(room);
  }

  /** The code of the room the user is in, or null. */
  async findCodeOfUser(userId: string): Promise<string | null> {
    return await this.rooms.findRoomCodeOfUser(userId);
  }

  /**
   * Adds the user to the room's lobby; a player of the room gets the room
   * again, so a repeated request changes nothing.
   */
  async join(userId: string, code: string): Promise<RoomView> {
    let joined = false;
    try {
      await this.dataSource.transaction(async (manager) => {
        const room = await this.rooms.lockOpenByCode(manager, code);
        if (!room) throw roomNotFound();
        if (await this.rooms.isPlayer(manager, room.id, userId)) return;
        // Players of a running game come back by reconnecting, not by joining.
        if (room.status !== 'lobby') throw roomInGame();
        if ((await this.rooms.countPlayers(manager, room.id)) >= ROOM_MAX_PLAYERS) {
          throw roomFull();
        }
        await this.rooms.insertPlayer(manager, room.id, userId);
        await this.rooms.bumpVersion(manager, room.id);
        joined = true;
      });
    } catch (error) {
      if (uniqueViolationConstraint(error) === 'roomPlayersUserUq') throw alreadyInRoom();
      throw error;
    }
    if (joined) this.changes.next({ code, joined: userId });
    return await this.view({ code });
  }

  /**
   * Takes the user out of the room. The host passes to the player who joined
   * first; the room closes when its last player leaves.
   */
  async leave(userId: string, code: string): Promise<void> {
    const closed = await this.dataSource.transaction(async (manager) => {
      const room = await this.rooms.lockOpenByCode(manager, code);
      if (!room) throw roomNotFound();
      if (!(await this.rooms.deletePlayer(manager, room.id, userId))) throw notInRoom();

      const next = await this.rooms.findFirstPlayer(manager, room.id);
      if (!next) {
        await this.rooms.close(manager, room.id);
        return true;
      }
      if (room.ownerId === userId) await this.rooms.setOwner(manager, room.id, next);
      await this.rooms.bumpVersion(manager, room.id);
      return false;
    });
    this.changes.next({ code, left: userId, ...(closed && { closed }) });
  }

  /**
   * Puts the player in a team, in the lobby only; a team holds
   * TEAM_MAX_PLAYERS. Picking the player's own team again changes nothing.
   */
  async pickTeam(userId: string, code: string, teamNo: TeamNumber): Promise<void> {
    const changed = await this.dataSource.transaction(async (manager) => {
      const room = await this.rooms.lockOpenByCode(manager, code);
      if (!room) throw roomNotFound();
      const player = await this.rooms.findPlayer(manager, room.id, userId);
      if (!player) throw notInRoom();
      if (room.status !== 'lobby') throw roomInGame();
      if (player.teamNo === teamNo) return false;
      if ((await this.rooms.countTeam(manager, room.id, teamNo)) >= TEAM_MAX_PLAYERS) {
        throw teamFull();
      }
      await this.rooms.setTeam(manager, room.id, userId, teamNo);
      await this.rooms.bumpVersion(manager, room.id);
      return true;
    });
    if (changed) this.changes.next({ code });
  }

  private async view(where: { code: string } | { id: string }): Promise<RoomView> {
    const room = await this.rooms.findOpen(where);
    // Closed or never existed; after a create or join, closed meanwhile.
    if (!room) throw roomNotFound();
    return toView(room);
  }
}

function toView(room: Room): RoomView {
  const translations = room.theme?.translations ?? [];
  return {
    code: room.code,
    language: room.language,
    theme: {
      id: room.theme!.id,
      code: room.theme!.code,
      titles: Object.fromEntries(
        LOCALES.map((locale) => [
          locale,
          translations.find((translation) => translation.locale === locale)?.title ?? '',
        ]),
      ) as RoomView['theme']['titles'],
    },
    roundSeconds: room.roundSeconds,
    targetScore: room.targetScore,
    rules: room.rules,
    status: room.status,
    hostId: room.ownerId,
    createdAt: room.createdAt,
    version: room.version,
    players: (room.players ?? []).map((player) => ({
      userId: player.userId,
      nickname: player.user!.nickname,
      teamNo: player.teamNo,
      joinedAt: player.joinedAt,
    })),
  };
}
