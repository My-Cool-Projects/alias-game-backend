import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';

import { In, Repository, type EntityManager } from 'typeorm';

import { TEAM_NUMBERS } from '../rooms/rooms.constants.js';
import type { StartingPlayer } from '../rooms/rooms.types.js';
import { GamePlayer } from './game-player.entity.js';
import { GameTeam } from './game-team.entity.js';
import { OPEN_ROUND_STATUSES, RUNNING_GAME_STATUSES } from './game.constants.js';
import { Game } from './game.entity.js';
import { Round } from './round.entity.js';

/**
 * Queries on games, their teams, players and rounds. Methods that take an
 * EntityManager run in the caller's transaction.
 */
@Injectable()
export class GameRepository {
  constructor(
    @InjectRepository(Game) private readonly games: Repository<Game>,
    @InjectRepository(GameTeam) private readonly teams: Repository<GameTeam>,
    @InjectRepository(GamePlayer) private readonly players: Repository<GamePlayer>,
    @InjectRepository(Round) private readonly rounds: Repository<Round>,
  ) {}

  /**
   * Inserts a running game of the room with both teams at 0 and its players;
   * a room with a running game already fails with a unique violation
   * (gamesOneRunningUq).
   */
  async insertGame(
    manager: EntityManager,
    roomId: string,
    players: readonly StartingPlayer[],
  ): Promise<string> {
    const { identifiers } = await manager.getRepository(Game).insert({ roomId });
    const gameId = (identifiers[0] as { id: string }).id;
    await manager
      .getRepository(GameTeam)
      .insert(TEAM_NUMBERS.map((teamNo) => ({ gameId, teamNo })));
    await manager
      .getRepository(GamePlayer)
      .insert(players.map(({ userId, teamNo }) => ({ gameId, userId, teamNo })));
    return gameId;
  }

  /** Inserts a round ready for its explainer to start. */
  async insertReadyRound(
    manager: EntityManager,
    round: { gameId: string; number: number; explainerId: string },
  ): Promise<void> {
    await manager.getRepository(Round).insert({ ...round, status: 'ready' });
  }

  /** The running game of the room with this code, or null. */
  async findRunningByCode(code: string): Promise<Game | null> {
    return await this.games.findOne({
      where: { room: { code }, status: In([...RUNNING_GAME_STATUSES]) },
    });
  }

  async findTeams(gameId: string): Promise<GameTeam[]> {
    return await this.teams.find({ where: { gameId }, order: { teamNo: 'ASC' } });
  }

  async findPlayers(gameId: string): Promise<GamePlayer[]> {
    return await this.players.find({ where: { gameId }, order: { teamNo: 'ASC', userId: 'ASC' } });
  }

  /** The open round of the game (ready, active or paused), or null. */
  async findOpenRound(gameId: string): Promise<Round | null> {
    return await this.rounds.findOne({
      where: { gameId, status: In([...OPEN_ROUND_STATUSES]) },
    });
  }
}
