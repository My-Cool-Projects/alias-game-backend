import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';

import { In, Repository, type EntityManager } from 'typeorm';

import { Room } from '../rooms/room.entity.js';
import { TEAM_NUMBERS } from '../rooms/rooms.constants.js';
import type { StartingPlayer } from '../rooms/rooms.types.js';
import { GamePlayer } from './game-player.entity.js';
import { GameTeam } from './game-team.entity.js';
import { OPEN_ROUND_STATUSES, RUNNING_GAME_STATUSES } from './game.constants.js';
import { Game } from './game.entity.js';
import type { RoundWordResult } from './game.types.js';
import { RoundWord } from './round-word.entity.js';
import { Round } from './round.entity.js';
import { ScoreEvent } from './score-event.entity.js';

/** What a change of the game needs of the row it locks. */
export interface LockedGame {
  id: string;
  roomId: string;
  status: Game['status'];
}

/** A word of a round with its text, for the summary and for the explainer. */
export interface RoundWordText {
  id: string;
  wordId: number;
  text: string;
  textNorm: string;
  result: RoundWordResult;
}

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
    @InjectRepository(RoundWord) private readonly roundWords: Repository<RoundWord>,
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
    await manager.getRepository(Round).insert({ ...round, status: 'ready', startedAt: null });
  }

  /** The running game of the room with this code, with the room's round length; or null. */
  async findRunningByCode(code: string): Promise<Game | null> {
    return await this.games.findOne({
      where: { room: { code }, status: In([...RUNNING_GAME_STATUSES]) },
      relations: { room: true },
      select: { room: { id: true, code: true, roundSeconds: true } },
    });
  }

  /**
   * The running game, locked until the transaction ends: every change of a
   * game runs under this lock, one after another; null when it no longer runs.
   */
  async lockRunning(manager: EntityManager, gameId: string): Promise<LockedGame | null> {
    return await manager.getRepository(Game).findOne({
      select: { id: true, roomId: true, status: true },
      where: { id: gameId, status: In([...RUNNING_GAME_STATUSES]) },
      lock: { mode: 'pessimistic_write' },
    });
  }

  /** The code of the game's room. */
  async findRoomCode(manager: EntityManager, roomId: string): Promise<string> {
    const room = await manager.getRepository(Room).findOneOrFail({
      select: { id: true, code: true },
      where: { id: roomId },
    });
    return room.code;
  }

  /** Marks a change players see; in the transaction of the change. */
  async bumpVersion(manager: EntityManager, gameId: string): Promise<void> {
    await manager.getRepository(Game).increment({ id: gameId }, 'version', 1);
  }

  /** The database's clock: the one deadlines are set and checked by. */
  async now(manager: EntityManager): Promise<Date> {
    const [{ now }] = (await manager.query('SELECT now() AS "now"')) as [{ now: Date }];
    return now;
  }

  /** A round by its id, in the caller's transaction; null when there is none. */
  async findRound(manager: EntityManager, roundId: string): Promise<Round | null> {
    return await manager.getRepository(Round).findOneBy({ id: roundId });
  }

  /** The open round of the game, in the caller's transaction. */
  async findOpenRoundIn(manager: EntityManager, gameId: string): Promise<Round | null> {
    return await manager.getRepository(Round).findOne({
      where: { gameId, status: In([...OPEN_ROUND_STATUSES]) },
    });
  }

  /** Starts a ready round now, for so many seconds, and gives its start and deadline. */
  async activateRound(
    manager: EntityManager,
    roundId: string,
    seconds: number,
  ): Promise<{ startedAt: Date; endsAt: Date }> {
    const [rows] = (await manager.query(
      `UPDATE "rounds" SET "status" = 'active', "startedAt" = now(),
         "endsAt" = now() + make_interval(secs => $2)
       WHERE "id" = $1 AND "status" = 'ready'
       RETURNING "startedAt", "endsAt"`,
      [roundId, seconds],
    )) as [{ startedAt: Date; endsAt: Date }[], number];
    return rows[0]!;
  }

  /** Ends an active round now. */
  async finishRound(manager: EntityManager, roundId: string): Promise<void> {
    await manager
      .getRepository(Round)
      .update({ id: roundId }, { status: 'finished', finishedAt: () => 'now()' });
  }

  /** Puts a word on the round's screen: the one pending word. */
  async showWord(manager: EntityManager, roundId: string, wordId: number): Promise<void> {
    await manager.getRepository(RoundWord).insert({ roundId, wordId });
  }

  /** Resolves the round's pending word with the result; null when none is pending. */
  async resolvePendingWord(
    manager: EntityManager,
    roundId: string,
    result: Exclude<RoundWordResult, 'pending'>,
  ): Promise<number | null> {
    const [rows] = (await manager.query(
      `UPDATE "round_words" SET "result" = $2, "resolvedAt" = now()
       WHERE "roundId" = $1 AND "result" = 'pending'
       RETURNING "wordId"`,
      [roundId, result],
    )) as [{ wordId: number }[], number];
    return rows[0]?.wordId ?? null;
  }

  /** The words of the round with their text, in the order they were shown. */
  async findRoundWords(manager: EntityManager, roundId: string): Promise<RoundWordText[]> {
    const words = await manager.getRepository(RoundWord).find({
      where: { roundId },
      relations: { word: true },
      order: { shownAt: 'ASC', id: 'ASC' },
    });
    return words.map(({ id, wordId, result, word }) => ({
      id,
      wordId,
      result,
      text: word!.text,
      textNorm: word!.textNorm,
    }));
  }

  /** The change of the round's team score, from its score events. */
  async sumRoundPoints(manager: EntityManager, roundId: string): Promise<number> {
    const { sum } = (await manager
      .getRepository(ScoreEvent)
      .createQueryBuilder('event')
      .select('COALESCE(SUM(event.delta), 0)', 'sum')
      .where('event.roundId = :roundId', { roundId })
      .getRawOne<{ sum: string }>())!;
    return Number(sum);
  }

  /** The players of the game, in the caller's transaction. */
  async findPlayersIn(manager: EntityManager, gameId: string): Promise<GamePlayer[]> {
    return await manager.getRepository(GamePlayer).find({ where: { gameId } });
  }

  /** How many rounds each player of the game explained, any status; players with none are absent. */
  async countTurns(manager: EntityManager, gameId: string): Promise<Map<string, number>> {
    const rows = await manager
      .getRepository(Round)
      .createQueryBuilder('round')
      .select('round.explainerId', 'userId')
      .addSelect('COUNT(*)', 'turns')
      .where('round.gameId = :gameId', { gameId })
      .groupBy('round.explainerId')
      .getRawMany<{ userId: string; turns: string }>();
    return new Map(rows.map(({ userId, turns }) => [userId, Number(turns)]));
  }

  /** The word on the screen of the game's active round, with its round; null when none. */
  async findShownWord(
    gameId: string,
  ): Promise<{ number: number; explainerId: string; text: string } | null> {
    const shown = await this.roundWords.findOne({
      where: { result: 'pending', round: { gameId, status: 'active' } },
      relations: { round: true, word: true },
    });
    return (
      shown && {
        number: shown.round!.number,
        explainerId: shown.round!.explainerId,
        text: shown.word!.text,
      }
    );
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
