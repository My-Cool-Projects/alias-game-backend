import { getQueueToken } from '@nestjs/bullmq';

import type { Queue } from 'bullmq';
import type { Socket } from 'socket.io-client';
import { DataSource } from 'typeorm';

import {
  EXPLAINER_AWAY_JOB,
  GAME_PAUSE_JOB,
  roomChannel,
  ROUND_END_JOB,
  ROUND_TIMERS_QUEUE,
  roundEndJobId,
} from './../src/game/game.constants.js';
import type {
  GameEnded,
  GameState,
  RoomState,
  RoundEnded,
  WordAssigned,
} from './../src/game/game.types.js';
import { PlayGateway } from './../src/game/play.gateway.js';
import { cleanUp } from './support/database.js';
import { startGameRoom, timerJob, type GameRoomKit, type Player } from './support/game-room.js';
import { eventually, send, stateWhere, waitFor } from './support/game-socket.js';

const WORDS = ['Cat', 'Dog', 'Owl', 'Fox', 'Bee', 'Ant', 'Cow', 'Pig', 'Rat', 'Bat'];

// Disconnects during a game (game rules, section 13): a team with fewer than
// two connected players pauses the game for 3 minutes, then the game ends
// without a winner; an explainer without a socket has 20 seconds before their
// round is cut short; a player who left may come back to their team. Two
// instances share PostgreSQL and Redis; timers run through the queue.
describe('Game pauses (e2e)', () => {
  let kit: GameRoomKit;
  let dataSource: DataSource;
  let queue: Queue;
  let players: Player[];

  interface Game {
    code: string;
    roomId: string;
    gameId: string;
    socketOf: Map<string, Socket>;
    state: GameState;
  }

  const gameStateWhere = (socket: Socket, check: (state: GameState) => boolean) =>
    new Promise<GameState>((resolve) => {
      const listener = (state: GameState) => {
        if (!check(state)) return;
        socket.off('game:state', listener);
        resolve(state);
      };
      socket.on('game:state', listener);
    });

  /** A started game, `perTeam` players a team: Alice, Bob(, Eve) against Carol, Dave(, Frank). */
  const startGame = async (perTeam: 2 | 3 = 2): Promise<Game> => {
    const [alice, bob, carol, dave, eve, frank] = players as [Player, ...Player[]];
    const teams: [Player, 1 | 2][] = [
      [alice, 1],
      [bob!, 1],
      [carol!, 2],
      [dave!, 2],
    ];
    if (perTeam === 3) teams.push([eve!, 1], [frank!, 2]);
    const { code, socketOf } = await kit.lobby(teams);
    const host = socketOf.get(alice.id)!;
    const state = waitFor<GameState>(host, 'game:state');
    expect(await send(host, 'game:start', { code })).toEqual({ ok: true });
    const [{ roomId, gameId }] = (await dataSource.query(
      `SELECT r."id" AS "roomId", g."id" AS "gameId" FROM "rooms" r
       JOIN "games" g ON g."roomId" = r."id" WHERE r."code" = $1`,
      [code],
    )) as [{ roomId: string; gameId: string }];
    return { code, roomId, gameId, socketOf, state: await state };
  };

  const playerOf = (userId: string) => players.find((player) => player.id === userId)!;
  const explainerId = (game: Game) => game.state.round!.explainerId;
  const teamOf = (game: Game, teamNo: number) =>
    game.state.players.filter((player) => player.teamNo === teamNo).map(({ userId }) => userId);
  /** A player of the explaining team who does not explain. */
  const guesserId = (game: Game) =>
    teamOf(game, game.state.round!.teamNo).find((userId) => userId !== explainerId(game))!;
  /** A player of the other team: they stay connected and watch. */
  const watcherOf = (game: Game) =>
    game.socketOf.get(teamOf(game, game.state.round!.teamNo === 1 ? 2 : 1)[0]!)!;

  /** The explainer starts the round; the room sees it active. */
  const startRound = async (game: Game) => {
    const watcher = watcherOf(game);
    const active = gameStateWhere(watcher, (state) => state.round?.status === 'active');
    expect(
      await send(game.socketOf.get(explainerId(game))!, 'round:start', { code: game.code }),
    ).toEqual({ ok: true });
    game.state = await active;
  };

  /** Closes every socket of the player. */
  const drop = (game: Game, userId: string) => {
    game.socketOf.get(userId)!.disconnect();
    game.socketOf.delete(userId);
  };

  /** A new socket of the player, as after a reconnect. */
  const reconnect = async (game: Game, userId: string) => {
    const socket = await kit.connect(playerOf(userId), kit.second);
    game.socketOf.set(userId, socket);
    return socket;
  };

  const gameRow = async (gameId: string) =>
    (
      (await dataSource.query('SELECT * FROM "games" WHERE "id" = $1', [gameId])) as Record<
        string,
        unknown
      >[]
    )[0]!;

  const roundRow = async (gameId: string, number: number) =>
    (
      (await dataSource.query('SELECT * FROM "rounds" WHERE "gameId" = $1 AND "number" = $2', [
        gameId,
        number,
      ])) as Record<string, unknown>[]
    )[0]!;

  const msBetween = (later: string | Date, earlier: string | Date) =>
    new Date(later).getTime() - new Date(earlier).getTime();

  beforeAll(async () => {
    kit = await startGameRoom(WORDS);
    dataSource = kit.dataSource;
    queue = kit.first.app.get<Queue>(getQueueToken(ROUND_TIMERS_QUEUE));
  });

  beforeEach(async () => {
    await queue.obliterate({ force: true });
    await cleanUp(dataSource, 'TRUNCATE "users" CASCADE');
    players = [];
    for (const nickname of ['Alice', 'Bob', 'Carol', 'Dave', 'Eve', 'Frank']) {
      players.push(await kit.insertPlayer(nickname));
    }
  });

  afterEach(() => {
    kit.disconnectAll();
  });

  afterAll(async () => {
    await kit.close();
  });

  describe('a team with fewer than two connected players', () => {
    it('pauses the game and its round, which keeps the time it had left', async () => {
      const game = await startGame();
      await startRound(game);
      const watcher = watcherOf(game);
      const paused = gameStateWhere(watcher, (state) => state.status === 'paused');

      drop(game, guesserId(game));

      const state = await paused;
      expect(msBetween(state.pausedUntil!, state.serverTime)).toBeGreaterThan(175_000);
      expect(msBetween(state.pausedUntil!, state.serverTime)).toBeLessThanOrEqual(180_000);
      expect(state.round).toMatchObject({ status: 'paused', endsAt: null });
      expect(state.round!.remainingMs).toBeGreaterThan(50_000);
      expect(state.round!.remainingMs).toBeLessThanOrEqual(60_000);
      expect(state.version).toBeGreaterThan(game.state.version);

      // Nobody plays meanwhile.
      expect(
        await send(game.socketOf.get(explainerId(game))!, 'word:skip', { code: game.code }),
      ).toMatchObject({ ok: false, code: 'ROUND_NOT_ACTIVE' });
      const timer = (await timerJob(queue, GAME_PAUSE_JOB, game.gameId))!;
      expect(await timer.getState()).toBe('delayed');
      expect(timer.delay).toBeGreaterThan(175_000);
    });

    it('runs again with the time left when the team is back, and shows the word again', async () => {
      const game = await startGame();
      await startRound(game);
      const watcher = watcherOf(game);
      const gone = guesserId(game);
      const paused = gameStateWhere(watcher, (state) => state.status === 'paused');
      drop(game, gone);
      const { round: frozen } = await paused;

      const explainer = game.socketOf.get(explainerId(game))!;
      const word = waitFor<WordAssigned>(explainer, 'word:assigned');
      const running = gameStateWhere(watcher, (state) => state.status === 'active');
      await reconnect(game, gone);

      const state = await running;
      expect(state.pausedUntil).toBeNull();
      expect(state.round).toMatchObject({ status: 'active', remainingMs: null });
      const left = msBetween(state.round!.endsAt!, state.serverTime);
      expect(left).toBeLessThanOrEqual(frozen!.remainingMs!);
      expect(left).toBeGreaterThan(frozen!.remainingMs! - 5_000);
      expect(await word).toMatchObject({ code: game.code, number: 1, wordNumber: 1 });
      // The round's timer follows its new deadline.
      const roundId = (await roundRow(game.gameId, 1)).id as string;
      const timer = (await timerJob(queue, ROUND_END_JOB, roundId))!;
      expect(timer.id).toBe(roundEndJobId(roundId, new Date(state.round!.endsAt!)));
      expect(await timer.getState()).toBe('delayed');
      expect(await send(explainer, 'word:skip', { code: game.code })).toEqual({ ok: true });
    });

    it('keeps a ready round waiting: the explainer cannot start it', async () => {
      const game = await startGame();
      const watcher = watcherOf(game);
      const paused = gameStateWhere(watcher, (state) => state.status === 'paused');

      drop(game, guesserId(game));

      expect((await paused).round).toMatchObject({ status: 'ready', remainingMs: null });
      expect(
        await send(game.socketOf.get(explainerId(game))!, 'round:start', { code: game.code }),
      ).toMatchObject({ ok: false, code: 'GAME_PAUSED' });
    });

    it('stops the explainer clock too: the explainer of a team of two waits with the game', async () => {
      const game = await startGame();
      await startRound(game);
      const watcher = watcherOf(game);
      const paused = gameStateWhere(watcher, (state) => state.status === 'paused');

      drop(game, explainerId(game));

      expect((await paused).round).toMatchObject({ status: 'paused', explainerAwayUntil: null });
      expect(
        await timerJob(queue, EXPLAINER_AWAY_JOB, (await roundRow(game.gameId, 1)).id as string),
      ).toBeUndefined();
    });

    it('ends the game without a winner when the pause runs out; the room is back in its lobby', async () => {
      const game = await startGame();
      await startRound(game);
      const watcher = watcherOf(game);
      const paused = gameStateWhere(watcher, (state) => state.status === 'paused');
      drop(game, guesserId(game));
      await paused;
      const ended = waitFor<GameEnded>(watcher, 'game:ended');
      const lobby = stateWhere(watcher, (state: RoomState) => state.status === 'lobby');

      await dataSource.query(
        `UPDATE "games" SET "pausedUntil" = now() - interval '1 second' WHERE "id" = $1`,
        [game.gameId],
      );
      await (await timerJob(queue, GAME_PAUSE_JOB, game.gameId))!.promote();

      expect(await ended).toEqual({
        code: game.code,
        reason: 'abandoned',
        winnerTeam: null,
        teams: [
          { teamNo: 1, score: 0 },
          { teamNo: 2, score: 0 },
        ],
      });
      await lobby;
      expect(await gameRow(game.gameId)).toMatchObject({
        status: 'aborted',
        winnerTeam: null,
        pausedUntil: null,
        finishedAt: expect.any(Date),
      });
      expect(await roundRow(game.gameId, 1)).toMatchObject({ status: 'aborted' });
    });

    it('still ends by score at a deadline that passed before the pause', async () => {
      const game = await startGame();
      await startRound(game);
      const first = game.state.round!.teamNo;
      const watcher = watcherOf(game);
      const second = gameStateWhere(watcher, (state) => state.round?.number === 2);
      await dataSource.query(
        `UPDATE "rounds" SET "endsAt" = now() - interval '1 second' WHERE "gameId" = $1 AND "number" = 1`,
        [game.gameId],
      );
      await (await timerJob(
        queue,
        ROUND_END_JOB,
        (await roundRow(game.gameId, 1)).id as string,
      ))!.promote();
      game.state = await second;
      await startRound(game);
      const other = game.state.round!.teamNo;
      expect(other).not.toBe(first);

      // The second team reached the target, and its round's time is over, when a player goes.
      await dataSource.query(
        `UPDATE "game_teams" SET "score" = 30 WHERE "gameId" = $1 AND "teamNo" = $2`,
        [game.gameId, other],
      );
      const roundId = (await roundRow(game.gameId, 2)).id as string;
      await dataSource.query(
        `UPDATE "rounds" SET "endsAt" = now() - interval '1 second' WHERE "id" = $1`,
        [roundId],
      );
      const paused = gameStateWhere(watcherOf(game), (state) => state.status === 'paused');
      drop(game, guesserId(game));
      expect((await paused).round).toMatchObject({ number: 2, status: 'active' });
      const ended = waitFor<GameEnded>(watcherOf(game), 'game:ended');

      await (await timerJob(queue, ROUND_END_JOB, roundId))!.promote();

      expect(await ended).toMatchObject({ reason: 'score', winnerTeam: other });
      expect(await gameRow(game.gameId)).toMatchObject({ status: 'finished', pausedUntil: null });
    });

    it('waits when the pause timer runs early', async () => {
      const game = await startGame();
      const watcher = watcherOf(game);
      const paused = gameStateWhere(watcher, (state) => state.status === 'paused');
      drop(game, guesserId(game));
      await paused;
      const job = (await timerJob(queue, GAME_PAUSE_JOB, game.gameId))!;

      await job.promote();

      expect(
        await eventually(
          async () => await job.getState(),
          (state) => state === 'delayed',
        ),
      ).toBe('delayed');
      expect(await gameRow(game.gameId)).toMatchObject({ status: 'paused' });
    });
  });

  describe('an explainer without a socket, in a team of three', () => {
    it('has 20 seconds to come back while the round runs, and plays on when back', async () => {
      const game = await startGame(3);
      await startRound(game);
      const watcher = watcherOf(game);
      const away = gameStateWhere(watcher, (state) => state.round?.explainerAwayUntil !== null);
      const explainer = explainerId(game);

      drop(game, explainer);

      const state = await away;
      expect(state.status).toBe('active');
      expect(state.round!.status).toBe('active');
      expect(msBetween(state.round!.explainerAwayUntil!, state.serverTime)).toBeGreaterThan(15_000);
      expect(msBetween(state.round!.explainerAwayUntil!, state.serverTime)).toBeLessThanOrEqual(
        20_000,
      );
      const roundId = (await roundRow(game.gameId, 1)).id as string;
      expect(await (await timerJob(queue, EXPLAINER_AWAY_JOB, roundId))!.getState()).toBe(
        'delayed',
      );

      const back = gameStateWhere(watcher, (next) => next.round?.explainerAwayUntil === null);
      await reconnect(game, explainer);
      expect((await back).round).toMatchObject({ status: 'active', number: 1 });
    });

    it('loses the round when not back in time: points kept, the other team plays', async () => {
      const game = await startGame(3);
      await startRound(game);
      const { teamNo } = game.state.round!;
      const watcher = watcherOf(game);
      const away = gameStateWhere(watcher, (state) => state.round?.explainerAwayUntil !== null);
      drop(game, explainerId(game));
      await away;
      const summary = waitFor<RoundEnded>(watcher, 'round:ended');
      const next = gameStateWhere(watcher, (state) => state.round?.number === 2);

      const roundId = (await roundRow(game.gameId, 1)).id as string;
      await dataSource.query(
        `UPDATE "rounds" SET "explainerAwayUntil" = now() - interval '1 second' WHERE "id" = $1`,
        [roundId],
      );
      await (await timerJob(queue, EXPLAINER_AWAY_JOB, roundId))!.promote();

      expect(await summary).toMatchObject({
        number: 1,
        reason: 'explainerGone',
        teamNo,
        words: [{ result: 'expired' }],
        points: 0,
      });
      expect((await next).round).toMatchObject({ status: 'ready', teamNo: teamNo === 1 ? 2 : 1 });
      expect(await roundRow(game.gameId, 1)).toMatchObject({ status: 'aborted' });
    });

    it('starts the 20 seconds for the explainer of a ready round too', async () => {
      const game = await startGame(3);
      const watcher = watcherOf(game);
      const away = gameStateWhere(watcher, (state) => state.round?.explainerAwayUntil !== null);

      drop(game, explainerId(game));

      expect((await away).round).toMatchObject({ status: 'ready' });
    });

    it('stops the 20 seconds when the game pauses: its timer then changes nothing', async () => {
      const game = await startGame(3);
      await startRound(game);
      const watcher = watcherOf(game);
      const explainer = explainerId(game);
      const away = gameStateWhere(watcher, (state) => state.round?.explainerAwayUntil !== null);
      drop(game, explainer);
      await away;
      const roundId = (await roundRow(game.gameId, 1)).id as string;
      const awayTimer = (await timerJob(queue, EXPLAINER_AWAY_JOB, roundId))!;
      const paused = gameStateWhere(watcher, (state) => state.status === 'paused');

      // One more of the team gone: one connected player left.
      drop(game, guesserId(game));

      expect((await paused).round).toMatchObject({ status: 'paused', explainerAwayUntil: null });
      await awayTimer.promote();
      expect(
        await eventually(
          async () => await awayTimer.getState(),
          (state) => state === 'completed',
        ),
      ).toBe('completed');
      expect(await roundRow(game.gameId, 1)).toMatchObject({ status: 'paused' });
    });
  });

  describe('a player who leaves during the game', () => {
    it('cuts the round of a leaving explainer short at once', async () => {
      const game = await startGame(3);
      await startRound(game);
      const watcher = watcherOf(game);
      const explainer = explainerId(game);
      const summary = waitFor<RoundEnded>(watcher, 'round:ended');
      const next = gameStateWhere(watcher, (state) => state.round?.number === 2);

      expect(await send(game.socketOf.get(explainer)!, 'room:leave', { code: game.code })).toEqual({
        ok: true,
      });

      expect(await summary).toMatchObject({ number: 1, reason: 'explainerGone' });
      const state = await next;
      expect(state.status).toBe('active');
      expect(state.players).toContainEqual(
        expect.objectContaining({ userId: explainer, left: true }),
      );
    });

    it('may come back to their team, and the paused game runs again', async () => {
      const game = await startGame();
      const watcher = watcherOf(game);
      const leaver = guesserId(game);
      const { teamNo } = game.state.round!;
      const paused = gameStateWhere(watcher, (state) => state.status === 'paused');

      expect(await send(game.socketOf.get(leaver)!, 'room:leave', { code: game.code })).toEqual({
        ok: true,
      });
      expect((await paused).players).toContainEqual({ userId: leaver, teamNo, left: true });

      const running = gameStateWhere(watcher, (state) => state.status === 'active');
      expect(await send(game.socketOf.get(leaver)!, 'room:join', { code: game.code })).toEqual({
        ok: true,
      });

      expect((await running).players).toContainEqual({ userId: leaver, teamNo, left: false });
      expect(
        await dataSource.query(
          'SELECT "teamNo" FROM "room_players" WHERE "roomId" = $1 AND "userId" = $2',
          [game.roomId, leaver],
        ),
      ).toEqual([{ teamNo }]);
    });

    it('watches a socket that came back through room:join like the others', async () => {
      const game = await startGame();
      const watcher = watcherOf(game);
      const leaver = guesserId(game);
      const paused = gameStateWhere(watcher, (state) => state.status === 'paused');
      expect(await send(game.socketOf.get(leaver)!, 'room:leave', { code: game.code })).toEqual({
        ok: true,
      });
      await paused;
      drop(game, leaver);
      // Connected while out of the room: the room is the socket's channel when it goes.
      const socket = await reconnect(game, leaver);
      const running = gameStateWhere(watcher, (state) => state.status === 'active');
      expect(await send(socket, 'room:join', { code: game.code })).toEqual({ ok: true });
      await running;
      await eventually(
        async () =>
          [
            ...(await kit.first.app
              .get(PlayGateway)
              .server.in(roomChannel(game.code))
              .fetchSockets()),
          ].length,
        (count) => count === 4,
      );
      const pausedAgain = gameStateWhere(watcher, (state) => state.status === 'paused');

      drop(game, leaver);

      expect((await pausedAgain).players).toContainEqual(
        expect.objectContaining({ userId: leaver, left: false }),
      );
    });

    it('still keeps out a user who does not play the game', async () => {
      const game = await startGame();
      const stranger = await kit.connect(players[4]!);

      expect(await send(stranger, 'room:join', { code: game.code })).toMatchObject({
        ok: false,
        code: 'ROOM_IN_GAME',
      });
    });

    it('ends the game without a winner when the last player leaves', async () => {
      const game = await startGame();

      for (const userId of game.socketOf.keys()) {
        expect(await send(game.socketOf.get(userId)!, 'room:leave', { code: game.code })).toEqual({
          ok: true,
        });
      }

      expect(
        await eventually(
          async () => await gameRow(game.gameId),
          (row) => row.status === 'aborted',
        ),
      ).toMatchObject({ status: 'aborted', winnerTeam: null });
      const [room] = (await dataSource.query('SELECT "status" FROM "rooms" WHERE "id" = $1', [
        game.roomId,
      ])) as [{ status: string }];
      expect(room.status).toBe('closed');
    });
  });
});
