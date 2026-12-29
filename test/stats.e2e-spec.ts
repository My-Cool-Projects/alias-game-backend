import { randomUUID } from 'node:crypto';

import { getQueueToken } from '@nestjs/bullmq';

import type { Queue } from 'bullmq';
import type { Socket } from 'socket.io-client';
import request from 'supertest';
import { DataSource } from 'typeorm';

import { ROUND_TIMERS_QUEUE } from './../src/game/game.constants.js';
import { GameService } from './../src/game/game.service.js';
import type { GameEnded, GameState, WordAssigned } from './../src/game/game.types.js';
import { STATS_QUEUE } from './../src/stats/stats.constants.js';
import { StatsService } from './../src/stats/stats.service.js';
import type { PlayerStats } from './../src/stats/stats.types.js';
import { cleanUp } from './support/database.js';
import {
  startGameRoom,
  type GameRoomKit,
  type Player,
  type TeamChoice,
} from './support/game-room.js';
import { eventually, send, sleep, waitFor } from './support/game-socket.js';

const ZERO: PlayerStats = {
  games: 0,
  wins: 0,
  draws: 0,
  losses: 0,
  wordsGuessed: 0,
  wordsExplained: 0,
  wordsSkipped: 0,
};

// The players' statistics (game rules, section 11; decisions of 29.12.2026):
// a game with a result goes into them in the background, once; a game ended
// without one, never. A player who left a game keeps their words but not the
// game. The theme has two words, so a game ends when both are out.
describe('Player stats (e2e)', () => {
  let kit: GameRoomKit;
  let dataSource: DataSource;
  let timers: Queue;
  let statsQueue: Queue;
  let players: Player[];

  interface Table {
    code: string;
    gameId: string;
    socketOf: Map<string, Socket>;
    state: GameState;
    word: string;
  }

  /** The players in their teams (the first hosts), their game started and its first round running. */
  const play = async (teams: [Player, TeamChoice][]): Promise<Table> => {
    const { code, socketOf } = await kit.lobby(teams, { targetScore: 10 });
    const host = socketOf.get(teams[0]![0].id)!;
    const started = waitFor<GameState>(host, 'game:state');
    expect(await send(host, 'game:start', { code })).toEqual({ ok: true });
    const explainer = socketOf.get((await started).round!.explainerId)!;
    const assigned = waitFor<WordAssigned>(explainer, 'word:assigned');
    const running = waitFor<GameState>(explainer, 'game:state');
    expect(await send(explainer, 'round:start', { code })).toEqual({ ok: true });
    const [{ text: word }, state] = await Promise.all([assigned, running]);
    const [{ id: gameId }] = (await dataSource.query(
      `SELECT g."id" FROM "games" g JOIN "rooms" r ON r."id" = g."roomId" WHERE r."code" = $1`,
      [code],
    )) as [{ id: string }];
    return { code, gameId, socketOf, state, word };
  };

  const explainerOf = (table: Table) => table.state.round!.explainerId;
  /** The explainer's teammates, in the order of the snapshot. */
  const guessersOf = (table: Table) =>
    table.state.players
      .filter((p) => p.teamNo === table.state.round!.teamNo && p.userId !== explainerOf(table))
      .map((p) => p.userId);
  const opponentsOf = (table: Table) =>
    table.state.players.filter((p) => p.teamNo !== table.state.round!.teamNo).map((p) => p.userId);

  /** What happens next on the explainer's screen: a new word, or the end of the game. */
  const next = (table: Table) => {
    const explainer = table.socketOf.get(explainerOf(table))!;
    return Promise.race([
      waitFor<WordAssigned>(explainer, 'word:assigned').then(({ text }) => {
        table.word = text;
        return null;
      }),
      waitFor<GameEnded>(explainer, 'game:ended'),
    ]);
  };

  const guess = async (table: Table, guesser: string) => {
    const after = next(table);
    expect(
      await send(table.socketOf.get(guesser)!, 'chat:message', {
        code: table.code,
        clientId: randomUUID(),
        text: table.word,
      }),
    ).toEqual({ ok: true });
    return await after;
  };

  const skip = async (table: Table) => {
    const after = next(table);
    expect(
      await send(table.socketOf.get(explainerOf(table))!, 'word:skip', { code: table.code }),
    ).toEqual({ ok: true });
    return await after;
  };

  const stats = () => kit.first.app.get(StatsService);
  const statsOf = (userId: string) => stats().findFor(userId);

  /** Once the game is recorded, each player's statistics. */
  const recorded = async (table: Table) => {
    await eventually(
      async () =>
        (await dataSource.query('SELECT "statsRecordedAt" FROM "games" WHERE "id" = $1', [
          table.gameId,
        ])) as { statsRecordedAt: Date | null }[],
      ([game]) => game?.statsRecordedAt != null,
    );
    return new Map(
      await Promise.all(
        table.state.players.map(async (p) => [p.userId, await statsOf(p.userId)] as const),
      ),
    );
  };

  beforeAll(async () => {
    kit = await startGameRoom(['Cat', 'Dog']);
    dataSource = kit.dataSource;
    timers = kit.first.app.get<Queue>(getQueueToken(ROUND_TIMERS_QUEUE));
    statsQueue = kit.first.app.get<Queue>(getQueueToken(STATS_QUEUE));
  });

  beforeEach(async () => {
    await timers.obliterate({ force: true });
    await statsQueue.obliterate({ force: true });
    await cleanUp(dataSource, 'TRUNCATE "users" CASCADE');
    players = [];
    for (const nickname of ['Alice', 'Bob', 'Carol', 'Dave', 'Erin', 'Frank']) {
      players.push(await kit.insertPlayer(nickname));
    }
  });

  afterEach(() => {
    kit.disconnectAll();
  });

  afterAll(async () => {
    await kit.close();
  });

  const twoOnTwo = (): [Player, TeamChoice][] =>
    players.slice(0, 4).map((p, index) => [p, index < 2 ? 1 : 2]);

  it('counts a win and a loss, and the words guessed and explained', async () => {
    const table = await play(twoOnTwo());
    const [guesser] = guessersOf(table) as [string];

    expect(await guess(table, guesser)).toBeNull();
    const ended = await guess(table, guesser);

    expect(ended).toMatchObject({ reason: 'noWords', winnerTeam: table.state.round!.teamNo });
    const of = await recorded(table);
    expect(of.get(explainerOf(table))).toEqual({ ...ZERO, games: 1, wins: 1, wordsExplained: 2 });
    expect(of.get(guesser)).toEqual({ ...ZERO, games: 1, wins: 1, wordsGuessed: 2 });
    for (const opponent of opponentsOf(table)) {
      expect(of.get(opponent)).toEqual({ ...ZERO, games: 1, losses: 1 });
    }
  });

  it('counts a draw, and the words skipped', async () => {
    const table = await play(twoOnTwo());
    const [guesser] = guessersOf(table) as [string];
    // One word guessed, then the last one skipped: the game ends at once, 1 - 1 = 0 to 0.
    expect(await guess(table, guesser)).toBeNull();

    expect(await skip(table)).toMatchObject({ reason: 'noWords', winnerTeam: null });

    const of = await recorded(table);
    for (const p of table.state.players) {
      expect(of.get(p.userId)).toMatchObject({ games: 1, draws: 1, wins: 0, losses: 0 });
    }
    expect(of.get(guesser)!.wordsGuessed).toBe(1);
    expect(of.get(explainerOf(table))).toMatchObject({ wordsExplained: 1, wordsSkipped: 1 });
  });

  it('gives a player who left the words they guessed, not the game', async () => {
    const table = await play(players.map((p, index) => [p, index < 3 ? 1 : 2]));
    const [leaver, stayer] = guessersOf(table) as [string, string];
    expect(await guess(table, leaver)).toBeNull();
    const watcher = table.socketOf.get(opponentsOf(table)[0]!)!;
    const left = new Promise<void>((resolve) => {
      const listener = (state: GameState) => {
        if (!state.players.some((p) => p.userId === leaver && p.left)) return;
        watcher.off('game:state', listener);
        resolve();
      };
      watcher.on('game:state', listener);
    });
    expect(await send(table.socketOf.get(leaver)!, 'room:leave', { code: table.code })).toEqual({
      ok: true,
    });
    // The game takes the leave in with its next presence check.
    await left;

    expect(await guess(table, stayer)).toMatchObject({ reason: 'noWords' });

    const of = await recorded(table);
    expect(of.get(leaver)).toEqual({ ...ZERO, wordsGuessed: 1 });
    expect(of.get(stayer)).toEqual({ ...ZERO, games: 1, wins: 1, wordsGuessed: 1 });
  });

  it('records a game once', async () => {
    const table = await play(twoOnTwo());
    const [guesser] = guessersOf(table) as [string];
    await guess(table, guesser);
    await guess(table, guesser);
    const before = await recorded(table);

    expect(await stats().record(table.gameId)).toBe(false);
    await stats().queueUnrecorded();
    await sleep(300);

    expect(await recorded(table)).toEqual(before);
  });

  it('queues a finished game again on start when its job was lost', async () => {
    const table = await play(twoOnTwo());
    const [guesser] = guessersOf(table) as [string];
    await guess(table, guesser);
    await guess(table, guesser);
    const before = await recorded(table);
    // As if the instance died between the game's end and its queuing.
    await statsQueue.obliterate({ force: true });
    await cleanUp(dataSource, 'TRUNCATE "user_stats"');
    await dataSource.query(`UPDATE "games" SET "statsRecordedAt" = NULL WHERE "id" = $1`, [
      table.gameId,
    ]);

    await stats().onApplicationBootstrap();

    expect(await recorded(table)).toEqual(before);
  });

  it('never counts a game ended without a result', async () => {
    const table = await play(twoOnTwo());
    const [guesser] = guessersOf(table) as [string];
    await guess(table, guesser);
    const ended = waitFor<GameEnded>(table.socketOf.get(guesser)!, 'game:ended');

    // A downtime over 10 minutes ends the game, interrupted.
    await kit.first.app.get(GameService).recoverAll(null, true);

    expect(await ended).toMatchObject({ reason: 'interrupted' });
    expect(await stats().record(table.gameId)).toBe(false);
    await stats().queueUnrecorded();
    await sleep(300);
    expect(await dataSource.query('SELECT * FROM "user_stats"')).toEqual([]);
    expect(await statsOf(guesser)).toEqual(ZERO);
  });

  describe('GET /me/stats', () => {
    const mine = (player?: Player) => {
      const call = request(kit.first.app.getHttpServer()).get('/api/v1/me/stats');
      return player ? call.set('Authorization', `Bearer ${player.token}`) : call;
    };

    it('gives all zero before the first game', async () => {
      const { body } = await mine(players[0]).expect(200);

      expect(body).toEqual(ZERO);
    });

    it("gives the player's own statistics, and nobody else's", async () => {
      const table = await play(twoOnTwo());
      const [guesser] = guessersOf(table) as [string];
      await guess(table, guesser);
      await guess(table, guesser);
      const of = await recorded(table);

      for (const player of players.slice(0, 4)) {
        expect((await mine(player).expect(200)).body).toEqual(of.get(player.id));
      }
      expect((await mine(players[5]).expect(200)).body).toEqual(ZERO);
    });

    it('needs a signed-in user', async () => {
      const { body } = await mine().expect(401);

      expect(body).toMatchObject({ statusCode: 401 });
    });
  });
});
