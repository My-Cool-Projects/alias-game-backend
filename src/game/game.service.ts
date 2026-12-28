import { Injectable, Logger } from '@nestjs/common';

import { Subject } from 'rxjs';
import { DataSource, type EntityManager } from 'typeorm';

import { notInRoom } from '../rooms/rooms.errors.js';
import { RoomsService } from '../rooms/rooms.service.js';
import type { TeamNumber } from '../rooms/rooms.types.js';
import { GamePoolService } from '../words/game-pool.service.js';
import type { PoolWord } from '../words/words.types.js';
import { gameNotRunning, notExplainer, noWords, roundNotReady } from './game.errors.js';
import { GameRepository } from './game.repository.js';
import type {
  GameChange,
  GameState,
  RoundEnded,
  RoundStarted,
  WordAssigned,
} from './game.types.js';
import { RoundTimers } from './round-timers.js';
import { otherTeam, pickExplainer, pickFirstTeam } from './turns.js';

/**
 * The game of a room: its start, its rounds, and its state as players see it.
 * The state lives in PostgreSQL (technical spec, A7); Redis holds only the
 * word pool and the round timers. Every change runs in one transaction under
 * the lock of the game's row, and bumps `games.version`.
 */
@Injectable()
export class GameService {
  private readonly changes = new Subject<GameChange>();
  /** Game changes, after they are committed: the game channel passes them on. */
  readonly changed$ = this.changes.asObservable();

  private readonly logger = new Logger(GameService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly rooms: RoomsService,
    private readonly games: GameRepository,
    private readonly pool: GamePoolService,
    private readonly timers: RoundTimers,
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
      await this.prepareRound(manager, gameId, 1, pickFirstTeam());

      const words = await this.pool.fill(room.id, {
        language: room.language,
        themeId: room.themeId,
        asOf: room.createdAt,
      });
      if (words === 0) throw noWords();
    });
    this.changes.next({ code });
  }

  /**
   * The explainer starts their ready round: its deadline is set by the
   * database's clock, the first word is drawn from the pool and shown to the
   * explainer only, and the round-end timer is set. A repeated start of the
   * running round changes nothing.
   */
  async startRound(userId: string, code: string): Promise<void> {
    if ((await this.rooms.findCodeOfUser(userId)) !== code) throw notInRoom();
    const game = await this.games.findRunningByCode(code);
    if (!game) throw gameNotRunning();
    // Drawn from Redis inside the transaction: put back if it fails.
    const held: { word?: PoolWord } = {};
    let started: { round: RoundStarted; word: WordAssigned } | null;
    try {
      started = await this.dataSource.transaction(async (manager) => {
        if (!(await this.games.lockRunning(manager, game.id))) throw gameNotRunning();
        const round = await this.games.findOpenRoundIn(manager, game.id);
        if (!round) throw roundNotReady();
        if (round.explainerId !== userId) throw notExplainer();
        if (round.status === 'active') return null;
        if (round.status !== 'ready') throw roundNotReady();

        // Words go back to the pool, so it empties only when all are guessed,
        // which ends the game first (#48).
        const word = await this.pool.draw(game.roomId);
        if (!word) throw new Error(`The word pool of room ${code} is empty`);
        held.word = word;
        const { startedAt, endsAt } = await this.games.activateRound(
          manager,
          round.id,
          game.room!.roundSeconds,
        );
        await this.games.showWord(manager, round.id, word.id);
        await this.games.bumpVersion(manager, game.id);
        // Before the commit: a failed commit leaves a timer that finds the round not active.
        await this.timers.scheduleEnd(round.id, endsAt);
        const players = await this.games.findPlayersIn(manager, game.id);
        const teamNo = players.find((player) => player.userId === userId)!.teamNo as TeamNumber;
        return {
          round: {
            code,
            number: round.number,
            teamNo,
            explainerId: userId,
            startedAt,
            endsAt,
            serverTime: new Date(),
          },
          word: { code, number: round.number, text: word.text },
        };
      });
    } catch (error) {
      if (held.word) await this.putBack(game.roomId, held.word);
      throw error;
    }
    if (!started) return;
    this.changes.next({
      code,
      roundStarted: started.round,
      word: { userId, assigned: started.word },
    });
  }

  /**
   * Ends the round at its deadline (the round-end timer): the word on the
   * screen expires and goes back to the pool, and the other team's next round
   * is ready at once, with its explainer; the room gets the summary. Only an
   * active round past its deadline by the database's clock ends: an earlier
   * call gives the deadline to wait for, and a later one changes nothing.
   */
  async endRound(roundId: string): Promise<{ notBefore?: Date }> {
    const ended = await this.dataSource.transaction(async (manager) => {
      const found = await this.games.findRound(manager, roundId);
      if (!found) return null;
      const game = await this.games.lockRunning(manager, found.gameId);
      if (!game) return null;
      // Read again under the lock: another change may have come first.
      const round = await this.games.findRound(manager, roundId);
      if (round?.status !== 'active' || !round.endsAt) return null;
      if (round.endsAt > (await this.games.now(manager))) return { notBefore: round.endsAt };

      const expiredId = await this.games.resolvePendingWord(manager, round.id, 'expired');
      await this.games.finishRound(manager, round.id);
      const players = await this.games.findPlayersIn(manager, game.id);
      const teamNo = players.find((player) => player.userId === round.explainerId)!
        .teamNo as TeamNumber;
      await this.prepareRound(manager, game.id, round.number + 1, otherTeam(teamNo));
      await this.games.bumpVersion(manager, game.id);

      const words = await this.games.findRoundWords(manager, round.id);
      const code = await this.games.findRoomCode(manager, game.roomId);
      const summary: RoundEnded = {
        code,
        number: round.number,
        teamNo,
        explainerId: round.explainerId,
        words: words.map(({ text, result }) => ({
          text,
          result: result as RoundEnded['words'][number]['result'],
        })),
        points: await this.games.sumRoundPoints(manager, round.id),
      };
      const expired = words.find((word) => word.wordId === expiredId);
      return { summary, roomId: game.roomId, expired };
    });
    if (!ended) return {};
    if ('notBefore' in ended) return { notBefore: ended.notBefore };

    // After the commit: a word put back twice could come up again after it is guessed.
    const { summary, roomId, expired } = ended;
    if (expired) {
      await this.putBack(roomId, {
        id: expired.wordId,
        text: expired.text,
        textNorm: expired.textNorm,
      });
    }
    this.changes.next({ code: summary.code, roundEnded: summary });
    return {};
  }

  /** The word on the user's screen, when they explain the active round of the room's game. */
  async findWordFor(userId: string, code: string): Promise<WordAssigned | null> {
    const game = await this.games.findRunningByCode(code);
    if (!game) return null;
    const shown = await this.games.findShownWord(game.id);
    if (shown?.explainerId !== userId) return null;
    return { code, number: shown.number, text: shown.text };
  }

  /**
   * Creates the team's next round, ready, with its explainer: at random among
   * the team's players still in the game who explained the fewest rounds.
   */
  private async prepareRound(
    manager: EntityManager,
    gameId: string,
    number: number,
    teamNo: TeamNumber,
  ): Promise<void> {
    const [players, turns] = await Promise.all([
      this.games.findPlayersIn(manager, gameId),
      this.games.countTurns(manager, gameId),
    ]);
    const explainerId = pickExplainer(
      players
        .filter((player) => player.teamNo === teamNo && player.leftAt === null)
        .map(({ userId }) => ({ userId, turns: turns.get(userId) ?? 0 })),
    );
    // A team keeps two players while the game runs; pauses (#49) handle fewer.
    if (!explainerId) throw new Error(`Team ${teamNo} of game ${gameId} has no player`);
    await this.games.insertReadyRound(manager, { gameId, number, explainerId });
  }

  /** Puts a drawn word back at the end of the pool; a failure loses it, which is logged. */
  private async putBack(roomId: string, word: PoolWord): Promise<void> {
    try {
      await this.pool.putBack(roomId, word);
    } catch (error) {
      this.logger.error(`Could not put word ${word.id} back in the pool of room ${roomId}`, error);
    }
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
