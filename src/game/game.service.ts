import { Injectable, Logger } from '@nestjs/common';

import { Subject } from 'rxjs';
import { DataSource, type EntityManager } from 'typeorm';

import { answerLimitErrors } from '../chat/answer-limits.js';
import { ChatService } from '../chat/chat.service.js';
import type { MessageKind } from '../chat/chat.types.js';
import { validationFailed } from '../common/index.js';
import { TEAM_MIN_PLAYERS, TEAM_NUMBERS } from '../rooms/rooms.constants.js';
import { notInRoom } from '../rooms/rooms.errors.js';
import { RoomsService } from '../rooms/rooms.service.js';
import type { RoomRules, TeamNumber } from '../rooms/rooms.types.js';
import { MaintenanceModeService } from '../settings/maintenance-mode.service.js';
import { StatsService } from '../stats/stats.service.js';
import { isCorrectAnswer } from '../words/answer.js';
import { GamePoolService } from '../words/game-pool.service.js';
import type { PoolWord } from '../words/words.types.js';
import { decideAfterRound, decideWithoutWords } from './game-end.js';
import type { GamePlayer } from './game-player.entity.js';
import type { GameTeam } from './game-team.entity.js';
import { EXPLAINER_AWAY_SECONDS, GAME_PAUSE_SECONDS } from './game.constants.js';
import type { Game } from './game.entity.js';
import {
  gameNotRunning,
  gamePaused,
  notExplainer,
  notYourTurn,
  noWords,
  roundNotActive,
  roundNotReady,
  skipLimit,
  wordChanged,
} from './game.errors.js';
import { GameRepository, type LockedGame, type RoundWordText } from './game.repository.js';
import type {
  GameChange,
  GameEnded,
  GameState,
  RoundEnded,
  RoundEndReason,
  RoundEvent,
  RoundStarted,
  ScoreUpdated,
  TeamValues,
  WordAssigned,
} from './game.types.js';
import { RoundTimers } from './round-timers.js';
import type { Round } from './round.entity.js';
import { applyRoundEvent, canSkip } from './scoring.js';
import { otherTeam, pickExplainer, pickFirstTeam } from './turns.js';

/** A running round under the game's lock: what an answer or a skip needs. */
interface ActiveRound {
  code: string;
  game: Game;
  round: Round;
  /** The team whose turn it is: the explainer's. */
  teamNo: TeamNumber;
  players: GamePlayer[];
}

/** A committed change of a game, and what is left to do after the commit. */
interface Outcome {
  change: GameChange;
  /** A word to put back at the end of the pool. */
  putBack?: PoolWord;
}

/**
 * The game of a room: its start, its rounds, answers and skips, its end, and
 * its state as players see it. The state lives in PostgreSQL (technical
 * spec, A7); Redis holds only the word pool and the round timers. Every change
 * runs in one transaction under the lock of the game's row, and bumps
 * `games.version`.
 *
 * Words drawn from the pool inside a transaction go back if it fails. Words
 * that go back after a change go back after its commit: one put back twice
 * could come up again after it is guessed, so a failure loses it instead.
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
    private readonly chat: ChatService,
    private readonly stats: StatsService,
    private readonly maintenance: MaintenanceModeService,
  ) {}

  /**
   * The host starts the game of the room (RoomsService checks the host, the
   * lobby and the teams). The game snapshots the players and their teams, a
   * random team plays first, and round 1 waits, ready, for an explainer picked
   * from that team. The word pool is filled in the same transaction, so a
   * theme without words in the room's dictionary version starts nothing.
   * No game starts in the maintenance mode; running ones finish.
   */
  async start(userId: string, code: string): Promise<void> {
    await this.maintenance.assertOff();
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
    this.changes.next({ code, checkPresence: true });
  }

  /**
   * The explainer starts their ready round: its deadline is set by the
   * database's clock, the first word is drawn from the pool and shown to the
   * explainer only, and the round-end timer is set. A repeated start of the
   * running round changes nothing.
   */
  async startRound(userId: string, code: string): Promise<void> {
    const game = await this.runningGameOf(userId, code);
    const held: { word?: PoolWord } = {};
    let started: { round: RoundStarted; word: WordAssigned } | null;
    try {
      started = await this.dataSource.transaction(async (manager) => {
        const locked = await this.games.lockRunning(manager, game.id);
        if (!locked) throw gameNotRunning();
        if (locked.status === 'paused') throw gamePaused();
        const round = await this.games.findOpenRoundIn(manager, game.id);
        if (!round) throw roundNotReady();
        if (round.explainerId !== userId) throw notExplainer();
        if (round.status === 'active') return null;
        if (round.status !== 'ready') throw roundNotReady();

        // A round ends with its word back in the pool, and the last word
        // guessed or skipped ends the game: a ready round always finds one.
        const word = await this.pool.draw(game.roomId);
        if (!word) throw new Error(`The word pool of room ${code} is empty`);
        held.word = word;
        const { startedAt, endsAt } = await this.games.activateRound(
          manager,
          round.id,
          game.room!.roundSeconds,
        );
        const wordNumber = await this.games.showWord(manager, round.id, word.id);
        await this.games.bumpVersion(manager, game.id);
        // Before the commit: a failed commit leaves a timer that finds the round not active.
        await this.timers.scheduleEnd(round.id, endsAt);
        const players = await this.games.findPlayersIn(manager, game.id);
        return {
          round: {
            code,
            number: round.number,
            teamNo: teamOfExplainer(players, round),
            explainerId: userId,
            startedAt,
            endsAt,
            serverTime: new Date(),
          },
          word: { code, number: round.number, wordNumber, text: word.text },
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
   * A player writes in the room's chat (chat:message; game rules, section 6).
   * What they may write depends on the game:
   *
   * - no game runs: every player of the room, a plain message;
   * - a round runs (active, before its deadline by the database's clock): its
   *   explainer a hint, a guesser of their team an answer within the answer
   *   limits; the other team only reads. The first right answer the server
   *   takes scores for the team (the streak bonus included) and shows the
   *   explainer the next word; when no word is left, the game ends at once
   *   by score. A wrong one is a message like any other;
   * - otherwise (a round ready or paused, a round's time just up): every
   *   player of the game, a plain message. An answer after the deadline is
   *   never scored.
   *
   * Every message is counted for the rate limit first. A message the user
   * sent before (the same clientId) is not stored or delivered again, and an
   * answer is not checked again: the sender gets the same acknowledgement.
   */
  async say(userId: string, code: string, clientId: string, text: string): Promise<void> {
    await this.chat.limit(userId);
    const game = await this.games.findRunningByCode(code);
    if (!game) {
      await this.sayInLobby(userId, code, clientId, text);
      return;
    }
    if ((await this.rooms.findCodeOfUser(userId)) !== code) throw notInRoom();
    const held: { word?: PoolWord } = {};
    let outcome: Outcome | null;
    try {
      outcome = await this.dataSource.transaction(async (manager) => {
        const post = async (kind: MessageKind, round: Round | null) =>
          await this.chat.post(manager, code, {
            roomId: game.roomId,
            round: round && { id: round.id, number: round.number },
            userId,
            clientId,
            kind,
            text,
          });
        // A game that ended meanwhile is back in its lobby.
        const locked = await this.games.lockRunning(manager, game.id);
        const round = locked && (await this.games.findOpenRoundIn(manager, game.id));
        if (
          round?.status !== 'active' ||
          !round.endsAt ||
          round.endsAt <= (await this.games.now(manager))
        ) {
          const message = await post('lobby', null);
          return message && { change: { code, message } };
        }
        if (userId === round.explainerId) {
          const message = await post('explanation', round);
          return message && { change: { code, message } };
        }
        const players = await this.games.findPlayersIn(manager, game.id);
        const teamNo = teamOfExplainer(players, round);
        const player = players.find((candidate) => candidate.userId === userId);
        if (player?.teamNo !== teamNo || player.leftAt !== null) throw notYourTurn();
        const errors = answerLimitErrors(text);
        if (errors.length > 0) throw validationFailed(errors);
        // Stored first: an answer sent again is not checked again.
        const message = await post('answer', round);
        if (!message) return null;
        const active: ActiveRound = { code, game, round, teamNo, players };
        return {
          change: { code, message, ...(await this.guess(manager, active, held, userId, text)) },
        };
      });
    } catch (error) {
      if (held.word) await this.putBack(game.roomId, held.word);
      throw error;
    }
    if (outcome) await this.afterCommit(game.roomId, outcome);
  }

  /**
   * The explainer skips the word, within the room's skip limit: the team loses
   * the skip penalty (never below 0), the streak starts again, and the next
   * word comes up. The skipped word goes to the end of the pool; when it is
   * the only one left, the skip still counts and the game ends at once by
   * score (decision of 28.12.2026).
   *
   * With `wordNumber`, only that word is skipped: when it was guessed, or
   * skipped by an earlier try, just before, nothing changes (WORD_CHANGED).
   */
  async skip(userId: string, code: string, wordNumber?: number): Promise<void> {
    await this.changeActiveRound(userId, code, async (manager, active, held) => {
      if (userId !== active.round.explainerId) throw notExplainer();
      // Before the limit: a repeated last skip is a word that is gone, not a fourth skip.
      if (
        wordNumber !== undefined &&
        wordNumber !== (await this.games.countWords(manager, active.round.id))
      ) {
        throw wordChanged();
      }
      if (!canSkip(active.round.skipsUsed, rulesOf(active.game))) throw skipLimit();
      const shown = await this.games.findPendingWord(manager, active.round.id);
      // An active round always shows a word.
      if (!shown) throw new Error(`Round ${active.round.id} shows no word`);

      await this.games.resolveWord(manager, shown.id, 'skipped');
      const scoreUpdated = await this.score(manager, active, shown.id, 'skip');
      // Drawn before the skipped word goes back: with no other word, the game ends.
      const next = await this.nextWord(manager, active, held);
      const skipsUsed = active.round.skipsUsed + 1;
      return {
        change: {
          code,
          wordSkipped: { code, number: active.round.number, skipsUsed },
          scoreUpdated,
          ...next,
        },
        // A finished game's pool is dropped.
        ...(!next.gameEnded && { putBack: toPoolWord(shown) }),
      };
    });
  }

  /**
   * Ends the round at its deadline (the round-end timer): the word on the
   * screen expires and goes back to the pool. Only an active round past its
   * deadline by the database's clock ends: an earlier call gives the deadline
   * to wait for, and a later one changes nothing. What follows is
   * closeRound's.
   */
  async endRound(roundId: string): Promise<{ notBefore?: Date }> {
    return await this.onRoundTimer(roundId, 'timeUp', (_, round, now) => {
      if (round.status !== 'active' || !round.endsAt) return null;
      return round.endsAt > now ? round.endsAt : 'now';
    });
  }

  /**
   * The explainer of the open round did not come back in time (the
   * explainer-away timer): the round is aborted, its points kept, and the turn
   * passes, as at its deadline. Not while the game is paused: a pause holds
   * every clock but its own (decision of 28.12.2026).
   */
  async dropAwayExplainer(roundId: string): Promise<{ notBefore?: Date }> {
    return await this.onRoundTimer(roundId, 'explainerGone', (game, round, now) => {
      if (game.status !== 'active' || !round.explainerAwayUntil) return null;
      if (round.status !== 'ready' && round.status !== 'active') return null;
      return round.explainerAwayUntil > now ? round.explainerAwayUntil : 'now';
    });
  }

  /**
   * The pause ran out (the game-pause timer) with a team still short of two
   * connected players: the game ends without a winner (abandoned) and the
   * room is back in its lobby. An earlier call gives the time to wait for.
   */
  async endPause(gameId: string): Promise<{ notBefore?: Date }> {
    const ended = await this.dataSource.transaction(async (manager) => {
      const game = await this.games.lockRunning(manager, gameId);
      if (game?.status !== 'paused' || !game.pausedUntil) return null;
      if (game.pausedUntil > (await this.games.now(manager))) {
        return { notBefore: game.pausedUntil };
      }
      const room = await this.games.findRoom(manager, game.roomId);
      return {
        roomId: game.roomId,
        outcome: await this.abandon(manager, game, room.code, 'abandoned'),
      };
    });
    if (!ended) return {};
    if ('notBefore' in ended) return { notBefore: ended.notBefore };
    await this.afterCommit(ended.roomId, ended.outcome);
    return {};
  }

  /**
   * Brings the game in line with who is there (game rules, section 13), under
   * its lock; true when that changed it. `online`: the players with a socket
   * now. A player no longer in the room left the game; one back in it plays
   * again. Then:
   *
   * - a team with fewer than two connected players pauses the game for
   *   GAME_PAUSE_SECONDS, its active round keeping the time it had left; the
   *   explainer's clock stops too;
   * - with both teams there again, the game and its round run again;
   * - in a running game, an explainer who left aborts the open round at once,
   *   and one without a socket has EXPLAINER_AWAY_SECONDS to come back while
   *   the round's time runs (decisions of 28.12.2026).
   *
   * The caller reads `online` before the lock, so it may be stale: it calls
   * again until nothing changes, and the last call sees who is there.
   *
   * `goneForMs`: after an instance died unseen, how long ago that was; an
   * explainer found without a socket then has that much less time to come
   * back, as their socket went with it.
   */
  async syncPresence(code: string, online: ReadonlySet<string>, goneForMs = 0): Promise<boolean> {
    const game = await this.games.findRunningByCode(code);
    if (!game) return false;
    const synced = await this.dataSource.transaction(async (manager) => {
      const locked = await this.games.lockRunning(manager, game.id);
      if (!locked) return null;
      const room = await this.games.findRoom(manager, locked.roomId);
      // Its last player left: nobody can come back.
      if (room.status === 'closed') {
        return {
          roomId: locked.roomId,
          outcome: await this.abandon(manager, locked, code, 'abandoned'),
        };
      }

      const inRoom = await this.games.findRoomPlayerIds(manager, locked.roomId);
      const players = await this.games.findPlayersIn(manager, locked.id);
      const gone = players.filter((p) => p.leftAt === null && !inRoom.has(p.userId));
      const back = players.filter((p) => p.leftAt !== null && inRoom.has(p.userId));
      await this.games.setLeft(
        manager,
        locked.id,
        gone.map(({ userId }) => userId),
        true,
      );
      await this.games.setLeft(
        manager,
        locked.id,
        back.map(({ userId }) => userId),
        false,
      );
      let changed = gone.length + back.length > 0;

      const connected = (userId: string) => inRoom.has(userId) && online.has(userId);
      const short = TEAM_NUMBERS.some(
        (teamNo) =>
          players.filter((p) => p.teamNo === teamNo && connected(p.userId)).length <
          TEAM_MIN_PLAYERS,
      );
      const round = await this.games.findOpenRoundIn(manager, locked.id);
      let outcome: Outcome = { change: { code } };

      if (short) {
        if (locked.status === 'active') {
          const until = await this.games.pauseGame(manager, locked.id, GAME_PAUSE_SECONDS);
          // Before the commit: a failed commit leaves a timer that finds the game not paused.
          await this.timers.schedulePauseEnd(locked.id, until);
          if (round?.status === 'active') await this.games.freezeRound(manager, round.id);
          changed = true;
        }
        if (round?.explainerAwayUntil) {
          await this.games.setExplainerAway(manager, round.id, null);
          changed = true;
        }
      } else {
        if (locked.status === 'paused') {
          await this.games.resumeGame(manager, locked.id);
          changed = true;
          if (round?.status === 'paused') {
            const endsAt = await this.games.resumeRound(manager, round.id);
            await this.timers.scheduleEnd(round.id, endsAt);
            const shown = await this.games.findPendingWord(manager, round.id);
            if (shown) {
              outcome.change.word = {
                userId: round.explainerId,
                assigned: {
                  code,
                  number: round.number,
                  wordNumber: await this.games.countWords(manager, round.id),
                  text: shown.text,
                },
              };
            }
          }
        }
        if (round && !inRoom.has(round.explainerId)) {
          const running: LockedGame = { ...locked, status: 'active', pausedUntil: null };
          outcome = await this.closeRound(manager, running, round, 'explainerGone');
          // This call goes on until nothing changes: no other check is asked for.
          delete outcome.change.checkPresence;
          changed = true;
        } else if (round && !online.has(round.explainerId)) {
          if (!round.explainerAwayUntil) {
            const until = await this.games.setExplainerAway(
              manager,
              round.id,
              EXPLAINER_AWAY_SECONDS,
              goneForMs,
            );
            await this.timers.scheduleExplainerAway(round.id, until!);
            changed = true;
          }
        } else if (round?.explainerAwayUntil) {
          await this.games.setExplainerAway(manager, round.id, null);
          changed = true;
        }
      }

      if (!changed) return null;
      if (!outcome.change.gameEnded) await this.games.bumpVersion(manager, locked.id);
      return { roomId: locked.roomId, outcome };
    });
    if (!synced) return false;
    await this.afterCommit(synced.roomId, synced.outcome);
    return true;
  }

  /**
   * After a start that found the server down (GameRecovery): every running
   * game gets the time nobody could play back on its deadlines (`extension`;
   * null: too short to matter), and timers for its deadlines again, which
   * changes nothing for those still queued. With `interrupt`, the downtime
   * was too long: every running game ends without a winner (interrupted).
   */
  async recoverAll(
    extension: { ms: number; since: Date } | null,
    interrupt = false,
  ): Promise<void> {
    for (const gameId of await this.games.findRunningIds()) {
      try {
        await this.recover(gameId, extension, interrupt);
      } catch (error) {
        this.logger.error(`Could not recover game ${gameId}`, error);
      }
    }
  }

  /** The codes of the rooms with a running game. */
  async findRunningCodes(): Promise<string[]> {
    return await this.games.findRunningCodes();
  }

  /** The players of the room's running game, gone ones too; null when none runs. */
  async findPlayerIds(code: string): Promise<string[] | null> {
    const game = await this.games.findRunningByCode(code);
    if (!game) return null;
    return (await this.games.findPlayers(game.id)).map(({ userId }) => userId);
  }

  /** The word on the user's screen, when they explain the active round of the room's game. */
  async findWordFor(userId: string, code: string): Promise<WordAssigned | null> {
    const game = await this.games.findRunningByCode(code);
    if (!game) return null;
    const shown = await this.games.findShownWord(game.id);
    if (shown?.explainerId !== userId) return null;
    const { number, wordNumber, text } = shown;
    return { code, number, wordNumber, text };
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
    const guessedWords = round ? await this.games.findGuessedWords(round.id) : [];
    return {
      code,
      version: game.version,
      status: game.status,
      pausedUntil: game.pausedUntil,
      winnerTeam: game.winnerTeam as TeamNumber | null,
      startedAt: game.startedAt,
      finishedAt: game.finishedAt,
      teams: teamsOf(teams),
      players: players.map(({ userId, teamNo, leftAt }) => ({
        userId,
        teamNo: teamNo as TeamNumber,
        left: leftAt !== null,
      })),
      round: round && {
        number: round.number,
        teamNo: teamOfExplainer(players, round),
        explainerId: round.explainerId,
        status: round.status,
        startedAt: round.startedAt,
        endsAt: round.endsAt,
        remainingMs: round.remainingMs,
        explainerAwayUntil: round.explainerAwayUntil,
        skipsUsed: round.skipsUsed,
        guessedWords,
      },
      serverTime: new Date(),
    };
  }

  private async recover(
    gameId: string,
    extension: { ms: number; since: Date } | null,
    interrupt: boolean,
  ): Promise<void> {
    const recovered = await this.dataSource.transaction(async (manager) => {
      const game = await this.games.lockRunning(manager, gameId);
      if (!game) return null;
      const room = await this.games.findRoom(manager, game.roomId);
      if (interrupt) {
        return {
          roomId: game.roomId,
          outcome: await this.abandon(manager, game, room.code, 'interrupted'),
        };
      }
      const moved =
        extension !== null &&
        (await this.games.extendDeadlines(manager, gameId, extension.ms, extension.since));
      if (moved) await this.games.bumpVersion(manager, gameId);

      // Before the commit, as everywhere: a timer that finds nothing due changes nothing.
      const locked = await this.games.lockRunning(manager, gameId);
      if (locked?.pausedUntil) await this.timers.schedulePauseEnd(gameId, locked.pausedUntil);
      const round = await this.games.findOpenRoundIn(manager, gameId);
      if (round?.status === 'active' && round.endsAt) {
        await this.timers.scheduleEnd(round.id, round.endsAt);
      }
      if (round?.explainerAwayUntil) {
        await this.timers.scheduleExplainerAway(round.id, round.explainerAwayUntil);
      }
      return moved ? { roomId: game.roomId, outcome: { change: { code: room.code } } } : null;
    });
    if (recovered) await this.afterCommit(recovered.roomId, recovered.outcome);
  }

  /**
   * Runs a round timer in one transaction under the game's lock: `due` gives
   * 'now' when the round ends now, the time to wait for, or null when the
   * timer has nothing left to do.
   */
  private async onRoundTimer(
    roundId: string,
    reason: RoundEndReason,
    due: (game: LockedGame, round: Round, now: Date) => 'now' | Date | null,
  ): Promise<{ notBefore?: Date }> {
    const ended = await this.dataSource.transaction(async (manager) => {
      const found = await this.games.findRound(manager, roundId);
      if (!found) return null;
      const game = await this.games.lockRunning(manager, found.gameId);
      if (!game) return null;
      // Read again under the lock: another change may have come first.
      const round = await this.games.findRound(manager, roundId);
      if (!round) return null;
      const when = due(game, round, await this.games.now(manager));
      if (when === null) return null;
      if (when !== 'now') return { notBefore: when };
      return { roomId: game.roomId, outcome: await this.closeRound(manager, game, round, reason) };
    });
    if (!ended) return {};
    if ('notBefore' in ended) return { notBefore: ended.notBefore };
    await this.afterCommit(ended.roomId, ended.outcome);
    return {};
  }

  /**
   * Ends the open round, at its deadline (timeUp) or cut short
   * (explainerGone); the word on the screen expires and goes back to the
   * pool, the points stay. The game ends when the circle is complete and a
   * team reached the target score with the scores apart; otherwise the other
   * team's next round is ready at once, with its explainer. The room gets the
   * summary.
   */
  private async closeRound(
    manager: EntityManager,
    game: LockedGame,
    round: Round,
    reason: RoundEndReason,
  ): Promise<Outcome> {
    const expiredId = await this.games.resolvePendingWord(manager, round.id, 'expired');
    if (reason === 'timeUp') await this.games.finishRound(manager, round.id);
    else await this.games.abortRound(manager, round.id);
    const players = await this.games.findPlayersIn(manager, game.id);
    const teamNo = teamOfExplainer(players, round);
    const room = await this.games.findRoom(manager, game.roomId);
    const words = await this.games.findRoundWords(manager, round.id);
    const roundEnded = await this.summarize(manager, room.code, round, teamNo, words, reason);

    const end = decideAfterRound(
      scoresOf(await this.games.findTeamsIn(manager, game.id)),
      await this.games.countTeamTurns(manager, game.id),
      room.targetScore,
    );
    if (end.over) {
      const gameEnded = await this.finish(manager, game.id, game.roomId, room.code, {
        reason: 'score',
        winnerTeam: end.winnerTeam,
      });
      return { change: { code: room.code, roundEnded, gameEnded } };
    }
    await this.prepareRound(manager, game.id, round.number + 1, otherTeam(teamNo));
    await this.games.bumpVersion(manager, game.id);
    const expired = words.find((word) => word.wordId === expiredId);
    return {
      change: { code: room.code, roundEnded, checkPresence: true },
      ...(expired && { putBack: toPoolWord(expired) }),
    };
  }

  /** Ends the game without a winner; its open round is cut short, its pool dropped. */
  private async abandon(
    manager: EntityManager,
    game: LockedGame,
    code: string,
    reason: 'abandoned' | 'interrupted',
  ): Promise<Outcome> {
    const round = await this.games.findOpenRoundIn(manager, game.id);
    if (round) {
      await this.games.resolvePendingWord(manager, round.id, 'expired');
      await this.games.abortRound(manager, round.id);
    }
    const gameEnded = await this.finish(manager, game.id, game.roomId, code, {
      reason,
      winnerTeam: null,
    });
    return { change: { code, gameEnded } };
  }

  /** The running game of the room with this code, for a player of the room. */
  private async runningGameOf(userId: string, code: string): Promise<Game> {
    if ((await this.rooms.findCodeOfUser(userId)) !== code) throw notInRoom();
    const game = await this.games.findRunningByCode(code);
    if (!game) throw gameNotRunning();
    return game;
  }

  /**
   * Runs a change of the room's active round (a skip) in one
   * transaction under the game's lock: the round must be active and before its
   * deadline by the database's clock, so a late skip is refused. The change
   * gives null when it changes nothing.
   */
  private async changeActiveRound(
    userId: string,
    code: string,
    change: (
      manager: EntityManager,
      active: ActiveRound,
      held: { word?: PoolWord },
    ) => Promise<Outcome | null>,
  ): Promise<void> {
    const game = await this.runningGameOf(userId, code);
    const held: { word?: PoolWord } = {};
    let outcome: Outcome | null;
    try {
      outcome = await this.dataSource.transaction(async (manager) => {
        if (!(await this.games.lockRunning(manager, game.id))) throw gameNotRunning();
        const round = await this.games.findOpenRoundIn(manager, game.id);
        if (
          round?.status !== 'active' ||
          !round.endsAt ||
          round.endsAt <= (await this.games.now(manager))
        ) {
          throw roundNotActive();
        }
        const players = await this.games.findPlayersIn(manager, game.id);
        const teamNo = teamOfExplainer(players, round);
        return await change(manager, { code, game, round, teamNo, players }, held);
      });
    } catch (error) {
      if (held.word) await this.putBack(game.roomId, held.word);
      throw error;
    }
    if (outcome) await this.afterCommit(game.roomId, outcome);
  }

  /** Applies a round event to the team's score and the round's counters; the new scores. */
  private async score(
    manager: EntityManager,
    { code, game, round, teamNo }: ActiveRound,
    roundWordId: string,
    event: RoundEvent,
  ): Promise<ScoreUpdated> {
    const teams = await this.games.findTeamsIn(manager, game.id);
    const team = teams.find((candidate) => candidate.teamNo === teamNo)!;
    const outcome = applyRoundEvent(
      {
        score: team.score,
        streak: round.streak,
        streakBonusGiven: await this.games.hasStreakBonus(manager, round.id),
      },
      event,
      rulesOf(game),
    );
    await this.games.setScore(manager, game.id, teamNo, outcome.score);
    await this.games.insertScoreEvents(
      manager,
      { gameId: game.id, teamNo, roundId: round.id, roundWordId },
      outcome.changes,
    );
    await this.games.updateRoundCounters(manager, round.id, {
      streak: outcome.streak,
      ...(event === 'skip' && { skipsUsed: round.skipsUsed + 1 }),
    });
    team.score = outcome.score;
    return { code, teams: teamsOf(teams) };
  }

  /**
   * Shows the explainer the next word, or, when none is left, ends the round
   * and the game at once by score (decision of 27.12.2026). Bumps the game's
   * version either way.
   */
  private async nextWord(
    manager: EntityManager,
    { code, game, round, teamNo }: ActiveRound,
    held: { word?: PoolWord },
  ): Promise<Pick<GameChange, 'word' | 'roundEnded' | 'gameEnded'>> {
    const word = await this.pool.draw(game.roomId);
    if (!word) {
      await this.games.finishRound(manager, round.id);
      const words = await this.games.findRoundWords(manager, round.id);
      const roundEnded = await this.summarize(manager, code, round, teamNo, words, 'timeUp');
      const end = decideWithoutWords(scoresOf(await this.games.findTeamsIn(manager, game.id)));
      const gameEnded = await this.finish(manager, game.id, game.roomId, code, {
        reason: 'noWords',
        winnerTeam: end.over ? end.winnerTeam : null,
      });
      return { roundEnded, gameEnded };
    }
    held.word = word;
    const wordNumber = await this.games.showWord(manager, round.id, word.id);
    await this.games.bumpVersion(manager, game.id);
    return {
      word: {
        userId: round.explainerId,
        assigned: { code, number: round.number, wordNumber, text: word.text },
      },
    };
  }

  /**
   * The game has its result: it is finished (aborted when abandoned), and the
   * room is back in its lobby with the same players and teams (decision of
   * 28.12.2026), unless its last player left it.
   */
  private async finish(
    manager: EntityManager,
    gameId: string,
    roomId: string,
    code: string,
    result: Pick<GameEnded, 'reason' | 'winnerTeam'>,
  ): Promise<GameEnded> {
    if (result.reason === 'abandoned' || result.reason === 'interrupted') {
      await this.games.abortGame(manager, gameId);
    } else {
      await this.games.finishGame(manager, gameId, result.winnerTeam);
    }
    await this.games.bumpVersion(manager, gameId);
    await this.rooms.returnToLobby(manager, roomId);
    const teams = teamsOf(await this.games.findTeamsIn(manager, gameId));
    return { code, ...result, teams };
  }

  /** The summary of a round that just ended. */
  private async summarize(
    manager: EntityManager,
    code: string,
    round: Round,
    teamNo: TeamNumber,
    words: readonly RoundWordText[],
    reason: RoundEndReason,
  ): Promise<RoundEnded> {
    return {
      code,
      number: round.number,
      reason,
      teamNo,
      explainerId: round.explainerId,
      words: words.map(({ text, result }) => ({
        text,
        result: result as RoundEnded['words'][number]['result'],
      })),
      points: await this.games.sumRoundPoints(manager, round.id),
    };
  }

  /** A plain message in a room that plays no game, from one of its players. */
  private async sayInLobby(
    userId: string,
    code: string,
    clientId: string,
    text: string,
  ): Promise<void> {
    const roomId = await this.chat.findRoomIdOfPlayer(userId, code);
    if (!roomId) throw notInRoom();
    const message = await this.chat.post(this.dataSource.manager, code, {
      roomId,
      round: null,
      userId,
      clientId,
      kind: 'lobby',
      text,
    });
    if (message) this.changes.next({ code, message });
  }

  /**
   * An answer of a guesser of the explaining team: when it names the word on
   * screen, the word is guessed and scored, and the next one comes up. What
   * it changed in the game; nothing for a wrong one.
   */
  private async guess(
    manager: EntityManager,
    active: ActiveRound,
    held: { word?: PoolWord },
    userId: string,
    text: string,
  ): Promise<Omit<GameChange, 'code'>> {
    const shown = await this.games.findPendingWord(manager, active.round.id);
    if (!shown || !isCorrectAnswer(text, shown.textNorm)) return {};

    await this.games.resolveWord(manager, shown.id, 'guessed', userId);
    const { code, round } = active;
    return {
      wordGuessed: { code, number: round.number, text: shown.text, guessedBy: userId },
      scoreUpdated: await this.score(manager, active, shown.id, 'guessed'),
      ...(await this.nextWord(manager, active, held)),
    };
  }

  /** After the commit: the word back to the pool, a finished game's pool and room, the events. */
  /**
   * Queues the players' statistics of the finished games: the one just ended
   * among them. Its end is committed: a failure here is only logged, and the
   * next start queues it again.
   */
  private async queueStats(): Promise<void> {
    try {
      await this.stats.queueUnrecorded();
    } catch (error) {
      this.logger.error('Could not queue the statistics of finished games', error);
    }
  }

  private async afterCommit(roomId: string, { change, putBack }: Outcome): Promise<void> {
    if (putBack) await this.putBack(roomId, putBack);
    if (change.gameEnded) {
      await this.clearPool(roomId);
      this.rooms.announce(change.code);
      await this.queueStats();
    }
    this.changes.next(change);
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
    const team = players.filter((player) => player.teamNo === teamNo);
    const staying = team.filter((player) => player.leftAt === null);
    // A team whose players all left waits, paused, for one to come back.
    const explainerId = pickExplainer(
      (staying.length > 0 ? staying : team).map(({ userId }) => ({
        userId,
        turns: turns.get(userId) ?? 0,
      })),
    );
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

  /** Drops a finished game's pool; the next game fills it anew. */
  private async clearPool(roomId: string): Promise<void> {
    try {
      await this.pool.clear(roomId);
    } catch (error) {
      this.logger.error(`Could not drop the word pool of room ${roomId}`, error);
    }
  }
}

function teamOfExplainer(players: readonly GamePlayer[], round: Round): TeamNumber {
  return players.find((player) => player.userId === round.explainerId)!.teamNo as TeamNumber;
}

function teamsOf(teams: readonly GameTeam[]): { teamNo: TeamNumber; score: number }[] {
  return teams.map(({ teamNo, score }) => ({ teamNo: teamNo as TeamNumber, score }));
}

function scoresOf(teams: readonly GameTeam[]): TeamValues {
  const scores = { 1: 0, 2: 0 };
  for (const { teamNo, score } of teams) scores[teamNo as TeamNumber] = score;
  return scores;
}

function rulesOf(game: Game): RoomRules {
  return game.room!.rules;
}

function toPoolWord({ wordId, text, textNorm }: RoundWordText): PoolWord {
  return { id: wordId, text, textNorm };
}
