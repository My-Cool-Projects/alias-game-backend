import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';

import { In, Repository, type EntityManager } from 'typeorm';

import { RoomPlayer } from '../rooms/room-player.entity.js';
import { Room } from '../rooms/room.entity.js';
import { TEAM_NUMBERS } from '../rooms/rooms.constants.js';
import type { StartingPlayer, TeamNumber } from '../rooms/rooms.types.js';
import { GamePlayer } from './game-player.entity.js';
import { GameTeam } from './game-team.entity.js';
import { OPEN_ROUND_STATUSES, RUNNING_GAME_STATUSES } from './game.constants.js';
import { Game } from './game.entity.js';
import type { GuessedWord, RoundWordResult, ScoreChange, TeamValues } from './game.types.js';
import { RoundWord } from './round-word.entity.js';
import { Round } from './round.entity.js';
import { ScoreEvent } from './score-event.entity.js';

/** What a change of the game needs of the row it locks. */
export interface LockedGame {
  id: string;
  roomId: string;
  status: Game['status'];
  pausedUntil: Date | null;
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
      select: {
        room: { id: true, code: true, roundSeconds: true, targetScore: true, rules: true },
      },
    });
  }

  /**
   * The running game, locked until the transaction ends: every change of a
   * game runs under this lock, one after another; null when it no longer runs.
   */
  async lockRunning(manager: EntityManager, gameId: string): Promise<LockedGame | null> {
    return await manager.getRepository(Game).findOne({
      select: { id: true, roomId: true, status: true, pausedUntil: true },
      where: { id: gameId, status: In([...RUNNING_GAME_STATUSES]) },
      lock: { mode: 'pessimistic_write' },
    });
  }

  /** The code, status and target score of the game's room. */
  async findRoom(
    manager: EntityManager,
    roomId: string,
  ): Promise<Pick<Room, 'code' | 'status' | 'targetScore'>> {
    return await manager.getRepository(Room).findOneOrFail({
      select: { id: true, code: true, status: true, targetScore: true },
      where: { id: roomId },
    });
  }

  /** The users in the game's room now: a player of the game who is not there left it. */
  async findRoomPlayerIds(manager: EntityManager, roomId: string): Promise<Set<string>> {
    const rows = await manager.getRepository(RoomPlayer).find({
      select: { userId: true },
      where: { roomId },
    });
    return new Set(rows.map(({ userId }) => userId));
  }

  /** Marks the players as gone from the game (left now) or back in it. */
  async setLeft(
    manager: EntityManager,
    gameId: string,
    userIds: readonly string[],
    left: boolean,
  ): Promise<void> {
    if (userIds.length === 0) return;
    await manager
      .getRepository(GamePlayer)
      .update({ gameId, userId: In([...userIds]) }, { leftAt: left ? () => 'now()' : null });
  }

  /** The codes of the rooms whose games run (active or paused), for a presence check of each. */
  async findRunningCodes(): Promise<string[]> {
    const rows = await this.games
      .createQueryBuilder('game')
      .innerJoin('game.room', 'room')
      .select('room.code', 'code')
      .where('game.status IN (:...statuses)', { statuses: [...RUNNING_GAME_STATUSES] })
      .getRawMany<{ code: string }>();
    return rows.map(({ code }) => code);
  }

  /** The ids of the running games (active or paused), for a recovery on start. */
  async findRunningIds(): Promise<string[]> {
    const games = await this.games.find({
      select: { id: true },
      where: { status: In([...RUNNING_GAME_STATUSES]) },
    });
    return games.map(({ id }) => id);
  }

  /**
   * Moves the game's deadlines that were still ahead at `since` (the round's
   * end, the pause's end, the absent explainer's) forward by `ms`: the time
   * nobody could play. True when one moved.
   */
  async extendDeadlines(
    manager: EntityManager,
    gameId: string,
    ms: number,
    since: Date,
  ): Promise<boolean> {
    const [, games] = (await manager.query(
      `UPDATE "games" SET "pausedUntil" = "pausedUntil" + make_interval(secs => $2 / 1000.0)
       WHERE "id" = $1 AND "pausedUntil" > $3`,
      [gameId, ms, since],
    )) as [unknown, number];
    const [, ends] = (await manager.query(
      `UPDATE "rounds" SET "endsAt" = "endsAt" + make_interval(secs => $2 / 1000.0)
       WHERE "gameId" = $1 AND "status" = 'active' AND "endsAt" > $3`,
      [gameId, ms, since],
    )) as [unknown, number];
    const [, absences] = (await manager.query(
      `UPDATE "rounds"
       SET "explainerAwayUntil" = "explainerAwayUntil" + make_interval(secs => $2 / 1000.0)
       WHERE "gameId" = $1 AND "status" IN ('ready', 'active') AND "explainerAwayUntil" > $3`,
      [gameId, ms, since],
    )) as [unknown, number];
    return games + ends + absences > 0;
  }

  /** Pauses the game for so many seconds and gives the time it ends without a winner. */
  async pauseGame(manager: EntityManager, gameId: string, seconds: number): Promise<Date> {
    const [rows] = (await manager.query(
      `UPDATE "games" SET "status" = 'paused', "pausedUntil" = now() + make_interval(secs => $2)
       WHERE "id" = $1 AND "status" = 'active'
       RETURNING "pausedUntil"`,
      [gameId, seconds],
    )) as [{ pausedUntil: Date }[], number];
    return rows[0]!.pausedUntil;
  }

  /** The paused game runs again. */
  async resumeGame(manager: EntityManager, gameId: string): Promise<void> {
    await manager
      .getRepository(Game)
      .update({ id: gameId, status: 'paused' }, { status: 'active', pausedUntil: null });
  }

  /** Ends the game without a result. */
  async abortGame(manager: EntityManager, gameId: string): Promise<void> {
    await manager.getRepository(Game).update(
      { id: gameId },
      {
        status: 'aborted',
        winnerTeam: null,
        pausedUntil: null,
        finishedAt: () => 'now()',
      },
    );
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

  /** Cuts an open round short now: a ready one never started. */
  async abortRound(manager: EntityManager, roundId: string): Promise<void> {
    await manager.query(
      `UPDATE "rounds" SET "status" = 'aborted', "finishedAt" = now(),
         "startedAt" = COALESCE("startedAt", now()), "endsAt" = NULL, "remainingMs" = NULL,
         "explainerAwayUntil" = NULL
       WHERE "id" = $1`,
      [roundId],
    );
  }

  /**
   * Pauses an active round before its deadline, keeping the time it has left;
   * false when its deadline has passed (its timer ends it).
   */
  async freezeRound(manager: EntityManager, roundId: string): Promise<boolean> {
    const [, affected] = (await manager.query(
      `UPDATE "rounds" SET "status" = 'paused', "endsAt" = NULL,
         "remainingMs" = CEIL(EXTRACT(EPOCH FROM "endsAt" - now()) * 1000)::integer
       WHERE "id" = $1 AND "status" = 'active' AND "endsAt" > now()`,
      [roundId],
    )) as [unknown, number];
    return affected === 1;
  }

  /** Runs a paused round again with the time it had left; its new deadline. */
  async resumeRound(manager: EntityManager, roundId: string): Promise<Date> {
    const [rows] = (await manager.query(
      `UPDATE "rounds" SET "status" = 'active',
         "endsAt" = now() + make_interval(secs => "remainingMs" / 1000.0), "remainingMs" = NULL
       WHERE "id" = $1 AND "status" = 'paused'
       RETURNING "endsAt"`,
      [roundId],
    )) as [{ endsAt: Date }[], number];
    return rows[0]!.endsAt;
  }

  /**
   * Gives the explainer of the open round so many seconds to come back, and
   * the time; null seconds: they are back. `goneForMs`: they have been gone
   * that long already (their instance died unseen), counted off the seconds,
   * down to now at the earliest.
   */
  async setExplainerAway(
    manager: EntityManager,
    roundId: string,
    seconds: number | null,
    goneForMs = 0,
  ): Promise<Date | null> {
    const [rows] = (await manager.query(
      `UPDATE "rounds" SET "explainerAwayUntil" = CASE WHEN $2::integer IS NULL THEN NULL
         ELSE greatest(now(), now() + make_interval(secs => $2::integer - $3::integer / 1000.0)) END
       WHERE "id" = $1
       RETURNING "explainerAwayUntil"`,
      [roundId, seconds, goneForMs],
    )) as [{ explainerAwayUntil: Date | null }[], number];
    return rows[0]!.explainerAwayUntil;
  }

  /** Puts a word on the round's screen: the one pending word. Returns its number in the round. */
  async showWord(manager: EntityManager, roundId: string, wordId: number): Promise<number> {
    await manager.getRepository(RoundWord).insert({ roundId, wordId });
    return await this.countWords(manager, roundId);
  }

  /** How many words the round showed: the number of the one on its screen. Under the game's lock. */
  async countWords(manager: EntityManager, roundId: string): Promise<number> {
    return await manager.getRepository(RoundWord).countBy({ roundId });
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

  /** The word on the round's screen, with its text; null when none is pending. */
  async findPendingWord(manager: EntityManager, roundId: string): Promise<RoundWordText | null> {
    const shown = await manager.getRepository(RoundWord).findOne({
      where: { roundId, result: 'pending' },
      relations: { word: true },
    });
    return (
      shown && {
        id: shown.id,
        wordId: shown.wordId,
        result: shown.result,
        text: shown.word!.text,
        textNorm: shown.word!.textNorm,
      }
    );
  }

  /** Resolves a shown word: guessed (by whom) or skipped. */
  async resolveWord(
    manager: EntityManager,
    roundWordId: string,
    result: 'guessed' | 'skipped',
    guessedBy: string | null = null,
  ): Promise<void> {
    await manager
      .getRepository(RoundWord)
      .update({ id: roundWordId }, { result, guessedBy, resolvedAt: () => 'now()' });
  }

  async findTeamsIn(manager: EntityManager, gameId: string): Promise<GameTeam[]> {
    return await manager
      .getRepository(GameTeam)
      .find({ where: { gameId }, order: { teamNo: 'ASC' } });
  }

  async setScore(
    manager: EntityManager,
    gameId: string,
    teamNo: TeamNumber,
    score: number,
  ): Promise<void> {
    await manager.getRepository(GameTeam).update({ gameId, teamNo }, { score });
  }

  /** Records the score changes of a word, in order. */
  async insertScoreEvents(
    manager: EntityManager,
    event: { gameId: string; teamNo: TeamNumber; roundId: string; roundWordId: string },
    changes: readonly ScoreChange[],
  ): Promise<void> {
    if (changes.length === 0) return;
    await manager
      .getRepository(ScoreEvent)
      .insert(changes.map(({ reason, delta }) => ({ ...event, reason, delta })));
  }

  /** Whether the round gave its streak bonus already. */
  async hasStreakBonus(manager: EntityManager, roundId: string): Promise<boolean> {
    return await manager
      .getRepository(ScoreEvent)
      .exists({ where: { roundId, reason: 'streakBonus' } });
  }

  async updateRoundCounters(
    manager: EntityManager,
    roundId: string,
    counters: { streak: number; skipsUsed?: number },
  ): Promise<void> {
    await manager.getRepository(Round).update({ id: roundId }, counters);
  }

  /** The rounds each team played, any status: the turns of the circle. */
  async countTeamTurns(manager: EntityManager, gameId: string): Promise<TeamValues> {
    const rows = await manager
      .getRepository(Round)
      .createQueryBuilder('round')
      .innerJoin(
        GamePlayer,
        'player',
        'player.gameId = round.gameId AND player.userId = round.explainerId',
      )
      .select('player.teamNo', 'teamNo')
      .addSelect('COUNT(*)', 'turns')
      .where('round.gameId = :gameId', { gameId })
      .groupBy('player.teamNo')
      .getRawMany<{ teamNo: number; turns: string }>();
    const turns = { 1: 0, 2: 0 };
    for (const { teamNo, turns: count } of rows) turns[teamNo as TeamNumber] = Number(count);
    return turns;
  }

  /** The game has its result; null winner is a draw. A paused game may end too, at a round's deadline. */
  async finishGame(
    manager: EntityManager,
    gameId: string,
    winnerTeam: TeamNumber | null,
  ): Promise<void> {
    await manager
      .getRepository(Game)
      .update(
        { id: gameId },
        { status: 'finished', winnerTeam, pausedUntil: null, finishedAt: () => 'now()' },
      );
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

  /**
   * The word on the screen of the game's active round, with its round; null
   * when none. One statement, as the caller holds no lock: read apart, the
   * number could already be that of the next word.
   */
  async findShownWord(gameId: string): Promise<{
    number: number;
    wordNumber: number;
    explainerId: string;
    text: string;
  } | null> {
    const shown = await this.roundWords
      .createQueryBuilder('shown')
      .innerJoin('shown.round', 'round')
      .innerJoin('shown.word', 'word')
      .select('round.number', 'number')
      .addSelect('round.explainerId', 'explainerId')
      .addSelect('word.text', 'text')
      .addSelect(
        (query) =>
          query
            .select('COUNT(*)::int')
            .from(RoundWord, 'counted')
            .where('counted.roundId = shown.roundId'),
        'wordNumber',
      )
      .where('round.gameId = :gameId', { gameId })
      .andWhere(`round.status = 'active' AND shown.result = 'pending'`)
      .getRawOne<{ number: number; wordNumber: number; explainerId: string; text: string }>();
    return shown ?? null;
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

  /** The words guessed in the round, in order. Never the one on the screen, nor a skipped one. */
  async findGuessedWords(roundId: string): Promise<GuessedWord[]> {
    return await this.roundWords
      .createQueryBuilder('shown')
      .innerJoin('shown.word', 'word')
      .select('word.text', 'text')
      .addSelect('shown.guessedBy', 'guessedBy')
      .where(`shown.roundId = :roundId AND shown.result = 'guessed'`, { roundId })
      .orderBy('shown.shownAt', 'ASC')
      .addOrderBy('shown.id', 'ASC')
      .getRawMany<GuessedWord>();
  }
}
