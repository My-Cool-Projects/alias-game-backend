import { Injectable } from '@nestjs/common';

import { Subject } from 'rxjs';
import { DataSource, type EntityManager } from 'typeorm';

import {
  LOCALES,
  uniqueViolationConstraint,
  ValidationErrorCode,
  validationFailed,
} from '../common/index.js';
import { MaintenanceModeService } from '../settings/maintenance-mode.service.js';
import { generateRoomCode } from './room-code.js';
import type { Room } from './room.entity.js';
import {
  DEFAULT_ROOM_RULES,
  ROOM_ABANDONED_AFTER_MS,
  ROOM_CODE_ATTEMPTS,
  ROOM_MAX_PLAYERS,
  TEAM_MAX_PLAYERS,
  TEAM_MIN_PLAYERS,
  TEAM_NUMBERS,
} from './rooms.constants.js';
import {
  alreadyInRoom,
  cannotKickSelf,
  notHost,
  notInRoom,
  playerNotFound,
  playerWithoutTeam,
  roomFull,
  roomInGame,
  roomNotFound,
  teamFull,
  teamTooSmall,
} from './rooms.errors.js';
import { RoomsRepository, type LockedRoom } from './rooms.repository.js';
import type {
  LobbyPlayers,
  NewRoom,
  RoomChange,
  RoomSettingsChanges,
  RoomView,
  StartingPlayer,
  TeamNumber,
} from './rooms.types.js';

/** The settings the host may change in the lobby. */
const SETTINGS = ['language', 'themeId', 'roundSeconds', 'targetScore'] as const;

/**
 * Rooms: creating one, joining it by code, picking a team and leaving it, and
 * the host rights of the lobby (settings, removing a player, handing over). A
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
    private readonly maintenance: MaintenanceModeService,
  ) {}

  /** Creates a room with the user as its host and first player; none in the maintenance mode. */
  async create(userId: string, settings: NewRoom): Promise<RoomView> {
    await this.maintenance.assertOff();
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
        const room = await this.view({ id: roomId });
        // The creator is a player like any other: their sockets follow them into the room.
        this.changes.next({ code: room.code, joined: userId });
        return room;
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

  /** The open room with this code, or null. */
  async find(code: string): Promise<RoomView | null> {
    const room = await this.rooms.findOpen({ code });
    return room && toView(room);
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
        if (room.status !== 'lobby') {
          // Only a player who left the running game comes back, to their team.
          const teamNo = await this.rooms.findRunningGameTeam(manager, room.id, userId);
          if (teamNo === null) throw roomInGame();
          await this.rooms.insertPlayer(manager, room.id, userId, teamNo);
          await this.rooms.bumpVersion(manager, room.id);
          joined = true;
          return;
        }
        if ((await this.rooms.countPlayers(manager, room.id)) >= ROOM_MAX_PLAYERS) {
          throw roomFull();
        }
        await this.rooms.insertPlayer(manager, room.id, userId);
        // Not abandoned: the new player has yet to connect.
        await this.rooms.markOccupied([room.id], manager);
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

  /** Every lobby with its players, for the maintenance job. */
  async findLobbies(): Promise<LobbyPlayers[]> {
    return await this.rooms.findLobbies();
  }

  /**
   * Closes the lobbies nobody plays in (technical spec, A9). `online`: the
   * players of `lobbies` with a socket connected, read just before. A lobby
   * with none of its players online is marked empty, if it was not yet; one
   * with someone online is not empty any more. A lobby empty for
   * ROOM_ABANDONED_AFTER_MS is closed, its players out of it, so they may
   * join another room. Gives the codes of the rooms it closed.
   */
  async closeAbandoned(lobbies: LobbyPlayers[], online: ReadonlySet<string>): Promise<string[]> {
    const occupied = (lobby: LobbyPlayers) => lobby.playerIds.some((id) => online.has(id));
    await this.rooms.markOccupied(lobbies.filter(occupied).map((lobby) => lobby.id));
    await this.rooms.markEmpty(
      lobbies.filter((lobby) => !occupied(lobby)).map((lobby) => lobby.id),
    );

    const closed: string[] = [];
    for (const { id, code } of await this.rooms.findAbandoned(ROOM_ABANDONED_AFTER_MS)) {
      const done = await this.dataSource.transaction(async (manager) => {
        if (!(await this.rooms.lockAbandoned(manager, id, ROOM_ABANDONED_AFTER_MS))) return false;
        await this.rooms.deletePlayers(manager, id);
        await this.rooms.close(manager, id);
        return true;
      });
      if (!done) continue;
      closed.push(code);
      this.changes.next({ code, closed: true });
    }
    return closed;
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

  /**
   * The host changes the room's settings, in the lobby only. The theme must
   * have words in the language the room ends up with. Settings the room
   * already has change nothing; the scoring rules and the dictionary version
   * (createdAt) stay as the room was created.
   */
  async changeSettings(userId: string, code: string, changes: RoomSettingsChanges): Promise<void> {
    if (SETTINGS.every((field) => changes[field] === undefined)) {
      throw validationFailed([{ field: '', code: ValidationErrorCode.NOTHING_TO_UPDATE }]);
    }
    const changed = await this.dataSource.transaction(async (manager) => {
      const room = await this.lockForHost(manager, userId, code);
      const update = Object.fromEntries(
        SETTINGS.filter(
          (field) => changes[field] !== undefined && changes[field] !== room[field],
        ).map((field) => [field, changes[field]]),
      ) as RoomSettingsChanges;
      if (Object.keys(update).length === 0) return false;

      if (update.language !== undefined || update.themeId !== undefined) {
        const themeId = update.themeId ?? room.themeId;
        const language = update.language ?? room.language;
        if (!(await this.rooms.isThemePlayable(themeId, language))) {
          throw validationFailed([
            { field: 'themeId', code: ValidationErrorCode.THEME_NOT_PLAYABLE },
          ]);
        }
      }
      await this.rooms.updateSettings(manager, room.id, update);
      await this.rooms.bumpVersion(manager, room.id);
      return true;
    });
    if (changed) this.changes.next({ code });
  }

  /** The host removes a player from the lobby; the player may join again. */
  async kick(userId: string, code: string, playerId: string): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      const room = await this.lockForHost(manager, userId, code);
      if (playerId === userId) throw cannotKickSelf();
      if (!(await this.rooms.deletePlayer(manager, room.id, playerId))) throw playerNotFound();
      await this.rooms.bumpVersion(manager, room.id);
    });
    this.changes.next({ code, left: playerId, kicked: true });
  }

  /** The host hands the host rights to another player, in the lobby only. */
  async passHost(userId: string, code: string, playerId: string): Promise<void> {
    const changed = await this.dataSource.transaction(async (manager) => {
      const room = await this.lockForHost(manager, userId, code);
      if (playerId === userId) return false;
      if (!(await this.rooms.isPlayer(manager, room.id, playerId))) throw playerNotFound();
      await this.rooms.setOwner(manager, room.id, playerId);
      await this.rooms.bumpVersion(manager, room.id);
      return true;
    });
    if (changed) this.changes.next({ code });
  }

  /**
   * The host starts a game, in the lobby only: every player must be in a
   * team, and each team needs TEAM_MIN_PLAYERS (at most TEAM_MAX_PLAYERS is
   * kept by team:join). `create` writes the game in the same transaction,
   * under the lock of the room, which then plays: a second start finds it
   * playing and fails with ROOM_IN_GAME.
   */
  async startGame<T>(
    userId: string,
    code: string,
    create: (manager: EntityManager, room: LockedRoom, players: StartingPlayer[]) => Promise<T>,
  ): Promise<T> {
    const result = await this.dataSource.transaction(async (manager) => {
      const room = await this.lockForHost(manager, userId, code);
      const players = await this.rooms.listPlayers(manager, room.id);
      if (players.some((player) => player.teamNo === null)) throw playerWithoutTeam();
      const teamed = players as StartingPlayer[];
      for (const teamNo of TEAM_NUMBERS) {
        if (teamed.filter((player) => player.teamNo === teamNo).length < TEAM_MIN_PLAYERS) {
          throw teamTooSmall();
        }
      }
      const created = await create(manager, room, teamed);
      await this.rooms.setStatus(manager, room.id, 'playing');
      await this.rooms.bumpVersion(manager, room.id);
      return created;
    });
    this.changes.next({ code });
    return result;
  }

  /**
   * The room's game ended: the room is back in its lobby with the same
   * players, teams and host, for a new game. In the game's transaction; tell
   * the players with `announce` after the commit. A room its last player
   * left stays closed.
   */
  async returnToLobby(manager: EntityManager, roomId: string): Promise<void> {
    if (await this.rooms.endPlaying(manager, roomId)) {
      await this.rooms.bumpVersion(manager, roomId);
    }
  }

  /** Passes a committed change of the room on to its players. */
  announce(code: string): void {
    this.changes.next({ code });
  }

  /**
   * Locks the open room for a host right: the user must be its host, and a
   * game must not be running (host rights end at the start).
   */
  private async lockForHost(
    manager: EntityManager,
    userId: string,
    code: string,
  ): Promise<LockedRoom> {
    const room = await this.rooms.lockOpenByCode(manager, code);
    if (!room) throw roomNotFound();
    if (room.ownerId !== userId) {
      throw (await this.rooms.isPlayer(manager, room.id, userId)) ? notHost() : notInRoom();
    }
    if (room.status !== 'lobby') throw roomInGame();
    return room;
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
