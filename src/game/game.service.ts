import { Injectable } from '@nestjs/common';

import { Subject } from 'rxjs';

import { RoomsService } from '../rooms/rooms.service.js';
import type { TeamNumber } from '../rooms/rooms.types.js';
import { GamePoolService } from '../words/game-pool.service.js';
import { noWords } from './game.errors.js';
import { GameRepository } from './game.repository.js';
import type { GameChange, GameState } from './game.types.js';
import { pickExplainer, pickFirstTeam } from './turns.js';

/**
 * The game of a room: its start, and its state as players see it. The state
 * lives in PostgreSQL (technical spec, A7); Redis holds only the word pool.
 */
@Injectable()
export class GameService {
  private readonly changes = new Subject<GameChange>();
  /** Game changes, after they are committed: the game channel passes them on. */
  readonly changed$ = this.changes.asObservable();

  constructor(
    private readonly rooms: RoomsService,
    private readonly games: GameRepository,
    private readonly pool: GamePoolService,
  ) {}

  /**
   * The host starts the game of the room (RoomsService checks the host, the
   * lobby and the teams). The game snapshots the players and their teams, a
   * random team plays first, and round 1 waits, ready, for an explainer picked
   * from that team. The word pool is filled in the same transaction, so a
   * theme without words in the room's dictionary version starts nothing.
   */
  async start(userId: string, code: string): Promise<void> {
    await this.rooms.startGame(userId, code, async (manager, room, players) => {
      const gameId = await this.games.insertGame(manager, room.id, players);
      const teamNo = pickFirstTeam();
      const explainerId = pickExplainer(
        players
          .filter((player) => player.teamNo === teamNo)
          .map(({ userId }) => ({ userId, turns: 0 })),
      );
      // RoomsService let only teams of TEAM_MIN_PLAYERS through.
      if (!explainerId) throw new Error(`Team ${teamNo} of room ${code} has no player`);
      await this.games.insertReadyRound(manager, { gameId, number: 1, explainerId });

      const words = await this.pool.fill(room.id, {
        language: room.language,
        themeId: room.themeId,
        asOf: room.createdAt,
      });
      if (words === 0) throw noWords();
    });
    this.changes.next({ code });
  }

  /** The running game of the room with this code, as players see it; null when none runs. */
  async findState(code: string): Promise<GameState | null> {
    const game = await this.games.findRunningByCode(code);
    if (!game) return null;
    const [teams, players, round] = await Promise.all([
      this.games.findTeams(game.id),
      this.games.findPlayers(game.id),
      this.games.findOpenRound(game.id),
    ]);
    const teamOf = new Map(players.map((player) => [player.userId, player.teamNo as TeamNumber]));
    return {
      code,
      version: game.version,
      status: game.status,
      winnerTeam: game.winnerTeam as TeamNumber | null,
      startedAt: game.startedAt,
      finishedAt: game.finishedAt,
      teams: teams.map(({ teamNo, score }) => ({ teamNo: teamNo as TeamNumber, score })),
      players: players.map(({ userId, teamNo, leftAt }) => ({
        userId,
        teamNo: teamNo as TeamNumber,
        left: leftAt !== null,
      })),
      round: round && {
        number: round.number,
        teamNo: teamOf.get(round.explainerId)!,
        explainerId: round.explainerId,
        status: round.status,
        startedAt: round.startedAt,
        endsAt: round.endsAt,
        remainingMs: round.remainingMs,
        skipsUsed: round.skipsUsed,
      },
      serverTime: new Date(),
    };
  }
}
