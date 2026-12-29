import { randomUUID } from 'node:crypto';

import { getQueueToken } from '@nestjs/bullmq';

import type { Queue } from 'bullmq';
import type { Socket } from 'socket.io-client';
import { DataSource } from 'typeorm';

import { ROUND_END_JOB, ROUND_TIMERS_QUEUE } from './../src/game/game.constants.js';
import type {
  GameEnded,
  GameState,
  RoomState,
  RoundEnded,
  WordAssigned,
} from './../src/game/game.types.js';
import { cleanUp } from './support/database.js';
import {
  startGameRoom,
  timerJob,
  type GameRoomKit,
  type Player,
  type TeamChoice,
} from './support/game-room.js';
import { eventually, send, stateWhere, waitFor } from './support/game-socket.js';

/** Enough for 9 guesses and a word to spare, few enough for both teams to run out. */
const WORDS = Array.from({ length: 12 }, (_, index) => `Word${index + 1}`);
const TARGET_SCORE = 10;

interface Stats {
  games: number;
  wins: number;
  draws: number;
  losses: number;
}

// Whole games over the game socket, the players spread over two instances
// (sprint 8): teams of different sizes, 6 on 2, played to the end by score,
// every player of each team explaining once before anyone explains again;
// and a draw, when the words run out with equal scores. Each ends in the
// players' statistics and with the room back in its lobby.
describe('Whole games (e2e)', () => {
  let kit: GameRoomKit;
  let dataSource: DataSource;
  let queue: Queue;
  let players: Player[];

  interface Table {
    code: string;
    gameId: string;
    host: Socket;
    socketOf: Map<string, Socket>;
    state: GameState;
    /** The latest word on each explainer's screen. */
    wordOf: Map<string, string>;
  }

  const say = (socket: Socket, code: string, text: string) =>
    send(socket, 'chat:message', { code, clientId: randomUUID(), text });

  /** A lobby of these teams, its game started: round 1 is ready. */
  const play = async (teams: [Player, TeamChoice][]): Promise<Table> => {
    const { code, socketOf } = await kit.lobby(teams, { targetScore: TARGET_SCORE });
    const host = socketOf.get(teams[0]![0].id)!;
    const wordOf = new Map<string, string>();
    for (const [userId, socket] of socketOf) {
      socket.on('word:assigned', (word: WordAssigned) => wordOf.set(userId, word.text));
    }
    const started = waitFor<GameState>(host, 'game:state');
    expect(await send(host, 'game:start', { code })).toEqual({ ok: true });
    const state = await started;
    const [{ id: gameId }] = (await dataSource.query(
      `SELECT g."id" FROM "games" g JOIN "rooms" r ON r."id" = g."roomId" WHERE r."code" = $1`,
      [code],
    )) as [{ id: string }];
    return { code, gameId, host, socketOf, state, wordOf };
  };

  const explainerOf = (table: Table) => table.socketOf.get(table.state.round!.explainerId)!;

  /** A teammate of the explainer, who guesses. */
  const guesserOf = (table: Table) => {
    const { explainerId, teamNo } = table.state.round!;
    const id = table.state.players.find(
      (p) => p.teamNo === teamNo && p.userId !== explainerId,
    )!.userId;
    return table.socketOf.get(id)!;
  };

  /** The explainer starts the ready round: they get its first word. */
  const startRound = async (table: Table) => {
    const explainer = explainerOf(table);
    const word = waitFor<WordAssigned>(explainer, 'word:assigned');
    const running = waitFor<GameState>(explainer, 'game:state');
    expect(await send(explainer, 'round:start', { code: table.code })).toEqual({ ok: true });
    await word;
    table.state = await running;
  };

  /** The guesser names the word on screen: the next word, or the end of the game. */
  const guess = async (table: Table) => {
    const explainer = explainerOf(table);
    const next = Promise.race([
      waitFor(explainer, 'word:assigned'),
      waitFor<GameEnded>(table.host, 'game:ended'),
    ]);
    const word = table.wordOf.get(table.state.round!.explainerId)!;
    expect(await say(guesserOf(table), table.code, word)).toEqual({ ok: true });
    await next;
  };

  /** The next game:state that satisfies the check; earlier ones are skipped. */
  const gameStateWhere = (socket: Socket, check: (state: GameState) => boolean) =>
    new Promise<GameState>((resolve) => {
      const listener = (state: GameState) => {
        if (!check(state)) return;
        socket.off('game:state', listener);
        resolve(state);
      };
      socket.on('game:state', listener);
    });

  /**
   * The round's time runs out through its timer; then the next round is
   * ready, or the game ended. A snapshot of an earlier change may still come
   * first: the next round's is the one with its number.
   */
  const timeOut = async (table: Table) => {
    const number = table.state.round!.number;
    const ended = waitFor<RoundEnded>(table.host, 'round:ended');
    const next = Promise.race([
      gameStateWhere(table.host, (state) => state.round?.number === number + 1),
      waitFor<GameEnded>(table.host, 'game:ended'),
    ]);
    const [rows] = (await dataSource.query(
      `UPDATE "rounds" SET "endsAt" = now() - interval '1 second'
       WHERE "status" = 'active' RETURNING "id"`,
    )) as [{ id: string }[], number];
    await (await timerJob(queue, ROUND_END_JOB, rows[0]!.id))!.promote();
    const summary = await ended;
    const after = await next;
    if ('players' in after) table.state = after;
    return { summary, ended: 'players' in after ? null : after };
  };

  /** Each player's statistics, once the game is recorded. */
  const statsOf = async (table: Table) => {
    await eventually(
      async () =>
        (await dataSource.query('SELECT "statsRecordedAt" FROM "games" WHERE "id" = $1', [
          table.gameId,
        ])) as { statsRecordedAt: Date | null }[],
      ([game]) => game?.statsRecordedAt != null,
    );
    const rows = (await dataSource.query(
      'SELECT "userId", "games", "wins", "draws", "losses" FROM "user_stats"',
    )) as (Stats & { userId: string })[];
    return new Map(rows.map(({ userId, ...stats }) => [userId, stats]));
  };

  beforeAll(async () => {
    kit = await startGameRoom(WORDS);
    dataSource = kit.dataSource;
    queue = kit.first.app.get<Queue>(getQueueToken(ROUND_TIMERS_QUEUE));
  }, 120_000);

  beforeEach(async () => {
    await queue.obliterate({ force: true });
    await cleanUp(dataSource, 'TRUNCATE "users" CASCADE');
    players = [];
    for (const nickname of ['Alice', 'Bob', 'Carol', 'Dave', 'Erin', 'Frank', 'Gina', 'Hugo']) {
      players.push(await kit.insertPlayer(nickname));
    }
  });

  afterEach(() => {
    kit.disconnectAll();
  });

  afterAll(async () => {
    await kit?.close();
  });

  it('is played 6 on 2: every player explains once a cycle, and the pair wins by score', async () => {
    const six = players.slice(0, 6);
    const pair = players.slice(6);
    const table = await play([
      ...six.map((p): [Player, TeamChoice] => [p, 1]),
      ...pair.map((p): [Player, TeamChoice] => [p, 2]),
    ]);
    const lobby = stateWhere(table.host, (room: RoomState) => room.status === 'lobby');
    const explainers: Record<1 | 2, string[]> = { 1: [], 2: [] };
    const turns: number[] = [];

    // Six full circles: the team of six needs as many rounds for each of its
    // players to explain once. The pair scores in the last one, so the game
    // ends after that circle.
    let ended: GameEnded | null = null;
    for (let number = 1; ended === null; number++) {
      const { teamNo, explainerId } = table.state.round!;
      expect(table.state.round).toMatchObject({ number, status: 'ready' });
      explainers[teamNo].push(explainerId);
      turns.push(teamNo);
      await startRound(table);
      // The pair's sixth round is in the sixth circle, whichever team opens it.
      // Nine in a row: the fifth gives the streak bonus, ten points.
      if (teamNo === 2 && explainers[2].length === six.length) {
        for (let word = 0; word < 9; word++) await guess(table);
      }
      const round = await timeOut(table);
      expect(round.summary).toMatchObject({ number, teamNo, reason: 'timeUp' });
      ended = round.ended;
    }

    // The teams took turns, two rounds a circle.
    expect(turns).toHaveLength(2 * six.length);
    for (let index = 1; index < turns.length; index++) {
      expect(turns[index]).not.toBe(turns[index - 1]);
    }
    // In the team of six, nobody explained twice; in the pair, both explained each cycle of two.
    expect(new Set(explainers[1])).toEqual(new Set(six.map((p) => p.id)));
    for (let cycle = 0; cycle < explainers[2].length; cycle += 2) {
      expect(new Set(explainers[2].slice(cycle, cycle + 2))).toEqual(
        new Set(pair.map((p) => p.id)),
      );
    }
    expect(ended).toEqual({
      code: table.code,
      reason: 'score',
      winnerTeam: 2,
      teams: [
        { teamNo: 1, score: 0 },
        { teamNo: 2, score: TARGET_SCORE },
      ],
    });
    await lobby;
    const stats = await statsOf(table);
    for (const p of six)
      expect(stats.get(p.id)).toEqual({ games: 1, wins: 0, draws: 0, losses: 1 });
    for (const p of pair)
      expect(stats.get(p.id)).toEqual({ games: 1, wins: 1, draws: 0, losses: 0 });
  }, 60_000);

  it('ends in a draw when the words run out with equal scores', async () => {
    const table = await play(players.slice(0, 4).map((p, index) => [p, index < 2 ? 1 : 2]));
    const lobby = stateWhere(table.host, (room: RoomState) => room.status === 'lobby');
    const half = WORDS.length / 2;

    // Below the target, each team guesses half of the words, with the streak
    // bonus: 7 each. The word on screen when the first round ends goes back to
    // the deck; the last word guessed ends the game at once, mid-round.
    await startRound(table);
    const first = table.state.round!.teamNo;
    for (let word = 0; word < half; word++) await guess(table);
    const { summary } = await timeOut(table);
    expect(summary).toMatchObject({ number: 1, teamNo: first, points: half + 1 });

    const ended = waitFor<GameEnded>(table.host, 'game:ended');
    await startRound(table);
    expect(table.state.round!.teamNo).not.toBe(first);
    for (let word = 0; word < half; word++) await guess(table);

    expect(await ended).toEqual({
      code: table.code,
      reason: 'noWords',
      winnerTeam: null,
      teams: [
        { teamNo: 1, score: half + 1 },
        { teamNo: 2, score: half + 1 },
      ],
    });
    await lobby;
    const stats = await statsOf(table);
    for (const p of players.slice(0, 4)) {
      expect(stats.get(p.id)).toEqual({ games: 1, wins: 0, draws: 1, losses: 0 });
    }
  }, 60_000);
});
