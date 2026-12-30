import { getQueueToken } from '@nestjs/bullmq';

import type { Queue } from 'bullmq';
import type { Socket } from 'socket.io-client';
import { DataSource } from 'typeorm';

import { ROUND_END_JOB, ROUND_TIMERS_QUEUE } from './../src/game/game.constants.js';
import { GameService } from './../src/game/game.service.js';
import type {
  GameState,
  RoundEnded,
  RoundStarted,
  WordAssigned,
} from './../src/game/game.types.js';
import { GamePoolService } from './../src/words/game-pool.service.js';
import { cleanUp } from './support/database.js';
import { startGameRoom, timerJob, type GameRoomKit, type Player } from './support/game-room.js';
import { eventually, send, sleep, waitFor } from './support/game-socket.js';

const WORDS = ['Cat', 'Dog', 'Owl'];

// Rounds of a running game: the explainer starts theirs, only they get the
// word, the round-end timer (BullMQ) ends it once at its deadline, and the
// other team's next round is ready with its explainer. Two instances share
// PostgreSQL and Redis; both run timer workers.
describe('Game rounds (e2e)', () => {
  let kit: GameRoomKit;
  let dataSource: DataSource;
  let queue: Queue;
  let alice: Player;
  let bob: Player;
  let carol: Player;
  let dave: Player;

  interface Started {
    code: string;
    roomId: string;
    socketOf: Map<string, Socket>;
    state: GameState;
  }

  /** A 2-on-2 game just started: Alice and Bob in team 1, Carol and Dave in team 2. */
  const startGame = async (): Promise<Started> => {
    const { code, socketOf } = await kit.lobby([
      [alice, 1],
      [bob, 1],
      [carol, 2],
      [dave, 2],
    ]);
    const state = waitFor<GameState>(socketOf.get(alice.id)!, 'game:state');
    expect(await send(socketOf.get(alice.id)!, 'game:start', { code })).toEqual({ ok: true });
    const [{ id: roomId }] = (await dataSource.query('SELECT "id" FROM "rooms" WHERE "code" = $1', [
      code,
    ])) as [{ id: string }];
    return { code, roomId, socketOf, state: await state };
  };

  /** The next game:state that satisfies the check. */
  const gameStateWhere = (socket: Socket, check: (state: GameState) => boolean) =>
    new Promise<GameState>((resolve) => {
      const listener = (state: GameState) => {
        if (!check(state)) return;
        socket.off('game:state', listener);
        resolve(state);
      };
      socket.on('game:state', listener);
    });

  const roundRow = async (number: number) =>
    (
      (await dataSource.query(
        `SELECT r.* FROM "rounds" r JOIN "games" g ON g."id" = r."gameId"
         WHERE g."status" = 'active' AND r."number" = $1`,
        [number],
      )) as Record<string, unknown>[]
    )[0];

  /** Puts the round's deadline in the past, then runs its timer now, through the queue. */
  const timeOut = async (number: number) => {
    const { id } = (await roundRow(number)) as { id: string };
    await dataSource.query(
      `UPDATE "rounds" SET "endsAt" = now() - interval '1 second' WHERE "id" = $1`,
      [id],
    );
    await (await timerJob(queue, ROUND_END_JOB, id))!.promote();
  };

  const explainerSocket = (game: Started, state: GameState) =>
    game.socketOf.get(state.round!.explainerId)!;

  beforeAll(async () => {
    kit = await startGameRoom(WORDS);
    dataSource = kit.dataSource;
    queue = kit.first.app.get<Queue>(getQueueToken(ROUND_TIMERS_QUEUE));
  });

  beforeEach(async () => {
    await queue.obliterate({ force: true });
    await cleanUp(dataSource, 'TRUNCATE "users" CASCADE');
    alice = await kit.insertPlayer('Alice');
    bob = await kit.insertPlayer('Bob');
    carol = await kit.insertPlayer('Carol');
    dave = await kit.insertPlayer('Dave');
  });

  afterEach(() => {
    kit.disconnectAll();
  });

  afterAll(async () => {
    await kit.close();
  });

  describe('round:start', () => {
    it('starts the round: the explainer alone gets the word, every player the deadline', async () => {
      const game = await startGame();
      const explainerId = game.state.round!.explainerId;
      const all = [...game.socketOf.entries()];
      const words: string[] = [];
      for (const [userId, socket] of all) {
        socket.on('word:assigned', () => words.push(userId));
      }
      const assigned = waitFor<WordAssigned>(game.socketOf.get(explainerId)!, 'word:assigned');
      const started = all.map(([, socket]) => waitFor<RoundStarted>(socket, 'round:started'));
      const states = all.map(([, socket]) =>
        gameStateWhere(socket, (state) => state.round?.status === 'active'),
      );

      expect(
        await send(game.socketOf.get(explainerId)!, 'round:start', { code: game.code }),
      ).toEqual({ ok: true });

      const word = await assigned;
      expect(word).toEqual({ code: game.code, number: 1, wordNumber: 1, text: expect.any(String) });
      expect(WORDS).toContain(word.text);
      const [roundStarted] = await Promise.all(started);
      expect(roundStarted).toEqual({
        code: game.code,
        number: 1,
        teamNo: game.state.round!.teamNo,
        explainerId,
        startedAt: expect.any(String),
        endsAt: expect.any(String),
        serverTime: expect.any(String),
      });
      // The room's 60 seconds, by the database's clock.
      expect(
        Date.parse(roundStarted!.endsAt as unknown as string) -
          Date.parse(roundStarted!.startedAt as unknown as string),
      ).toBe(60_000);
      const [state] = await Promise.all(states);
      expect(state!.version).toBe(game.state.version + 1);
      expect(state!.round).toMatchObject({
        number: 1,
        status: 'active',
        startedAt: roundStarted!.startedAt,
        endsAt: roundStarted!.endsAt,
      });
      // Nobody else, and no snapshot, carries the word.
      await sleep(100);
      expect(words).toEqual([explainerId]);
      expect(JSON.stringify([state, roundStarted])).not.toContain(word.text);

      expect(await kit.first.app.get(GamePoolService).size(game.roomId)).toBe(WORDS.length - 1);
      const timer = (await timerJob(queue, ROUND_END_JOB, (await roundRow(1))!.id as string))!;
      expect(await timer.getState()).toBe('delayed');
      expect(timer.delay).toBeGreaterThan(55_000);
      expect(timer.delay).toBeLessThanOrEqual(60_000);
    });

    it('changes nothing when the explainer starts the running round again', async () => {
      const game = await startGame();
      const socket = explainerSocket(game, game.state);
      await send(socket, 'round:start', { code: game.code });
      const before = (await roundRow(1))!;

      expect(await send(socket, 'round:start', { code: game.code })).toEqual({ ok: true });

      expect(await roundRow(1)).toEqual(before);
      const [{ n }] = (await dataSource.query('SELECT count(*) AS "n" FROM "round_words"')) as [
        { n: string },
      ];
      expect(Number(n)).toBe(1);
    });

    it('is only for the explainer', async () => {
      const game = await startGame();
      const explainerId = game.state.round!.explainerId;
      const others = [alice, bob, carol, dave].filter((player) => player.id !== explainerId);

      for (const player of others) {
        expect(
          await send(game.socketOf.get(player.id)!, 'round:start', { code: game.code }),
        ).toEqual({ ok: false, code: 'NOT_EXPLAINER' });
      }
      expect((await roundRow(1))!.status).toBe('ready');
    });

    it('refuses a user outside the room, and a room without a game', async () => {
      const game = await startGame();
      const eve = await kit.insertPlayer('Eve');
      const eveSocket = await kit.connect(eve);
      expect(await send(eveSocket, 'round:start', { code: game.code })).toEqual({
        ok: false,
        code: 'NOT_IN_ROOM',
      });

      const { code, socketOf } = await kit.lobby([[eve, 1]]);
      expect(await send(socketOf.get(eve.id)!, 'round:start', { code })).toEqual({
        ok: false,
        code: 'GAME_NOT_RUNNING',
      });
    });

    it('sends the explainer their word again on room:sync, and nobody else', async () => {
      const game = await startGame();
      const explainerId = game.state.round!.explainerId;
      const explainer = game.socketOf.get(explainerId)!;
      const assigned = waitFor<WordAssigned>(explainer, 'word:assigned');
      await send(explainer, 'round:start', { code: game.code });
      const word = await assigned;

      const again = waitFor<WordAssigned>(explainer, 'word:assigned');
      expect(await send(explainer, 'room:sync')).toEqual({ ok: true });
      expect(await again).toEqual(word);

      const other = game.socketOf.get(
        [alice, bob, carol, dave].find((player) => player.id !== explainerId)!.id,
      )!;
      let words = 0;
      other.on('word:assigned', () => words++);
      await send(other, 'room:sync');
      expect(words).toBe(0);
    });
  });

  describe('the round-end timer', () => {
    it('ends the round at its deadline: summary, word back in the pool, the other team ready', async () => {
      const game = await startGame();
      const first = game.state.round!;
      const explainer = explainerSocket(game, game.state);
      const assigned = waitFor<WordAssigned>(explainer, 'word:assigned');
      await send(explainer, 'round:start', { code: game.code });
      const word = await assigned;
      const all = [...game.socketOf.values()];
      const summaries = all.map((socket) => waitFor<RoundEnded>(socket, 'round:ended'));
      const next = gameStateWhere(all[0]!, (state) => state.round?.number === 2);

      await timeOut(1);

      for (const summary of await Promise.all(summaries)) {
        expect(summary).toEqual({
          code: game.code,
          number: 1,
          reason: 'timeUp',
          teamNo: first.teamNo,
          explainerId: first.explainerId,
          words: [{ text: word.text, result: 'expired' }],
          points: 0,
        });
      }
      const state = await next;
      expect(state.round).toEqual({
        number: 2,
        teamNo: first.teamNo === 1 ? 2 : 1,
        explainerId: expect.any(String),
        status: 'ready',
        startedAt: null,
        endsAt: null,
        remainingMs: null,
        explainerAwayUntil: null,
        skipsUsed: 0,
        guessedWords: [],
      });
      expect(state.players).toContainEqual({
        userId: state.round!.explainerId,
        teamNo: state.round!.teamNo,
        left: false,
      });
      expect(state.version).toBe(game.state.version + 2);
      expect(state.teams).toEqual([
        { teamNo: 1, score: 0 },
        { teamNo: 2, score: 0 },
      ]);
      expect((await roundRow(1))!).toMatchObject({
        status: 'finished',
        finishedAt: expect.any(Date),
      });
      expect(await kit.first.app.get(GamePoolService).size(game.roomId)).toBe(WORDS.length);
    });

    it('waits when it runs before the deadline', async () => {
      const game = await startGame();
      await send(explainerSocket(game, game.state), 'round:start', { code: game.code });
      const { id } = (await roundRow(1)) as { id: string };
      const job = (await timerJob(queue, ROUND_END_JOB, id))!;

      await job.promote();

      // Run, found the deadline ahead, and delayed again.
      expect(
        await eventually(
          async () => await job.getState(),
          (state) => state === 'delayed',
        ),
      ).toBe('delayed');
      await sleep(200);
      expect((await roundRow(1))!.status).toBe('active');
    });

    it('ends a round once, however often it runs', async () => {
      const game = await startGame();
      await send(explainerSocket(game, game.state), 'round:start', { code: game.code });
      let ended = 0;
      game.socketOf.get(alice.id)!.on('round:ended', () => ended++);
      const summary = waitFor(game.socketOf.get(alice.id)!, 'round:ended');
      await timeOut(1);
      await summary;
      const { id } = (await roundRow(1)) as { id: string };

      const service = kit.second.app.get(GameService);
      await Promise.all([service.endRound(id), service.endRound(id)]);

      await sleep(200);
      expect(ended).toBe(1);
      const [{ n }] = (await dataSource.query('SELECT count(*) AS "n" FROM "rounds"')) as [
        { n: string },
      ];
      expect(Number(n)).toBe(2);
      expect(await kit.first.app.get(GamePoolService).size(game.roomId)).toBe(WORDS.length);
    });

    it('changes nothing for a round that is still ready', async () => {
      await startGame();
      const { id } = (await roundRow(1)) as { id: string };

      expect(await kit.first.app.get(GameService).endRound(id)).toEqual({});

      expect((await roundRow(1))!.status).toBe('ready');
    });
  });

  it('alternates the teams, and every player explains once before anyone explains again', async () => {
    const game = await startGame();
    const watcher = game.socketOf.get(alice.id)!;
    let state = game.state;
    const explainers: { teamNo: number; explainerId: string }[] = [];

    for (let number = 1; number <= 8; number++) {
      const round = state.round!;
      expect(round.number).toBe(number);
      explainers.push({ teamNo: round.teamNo, explainerId: round.explainerId });
      const next = gameStateWhere(watcher, (snapshot) => snapshot.round?.number === number + 1);
      expect(await send(explainerSocket(game, state), 'round:start', { code: game.code })).toEqual({
        ok: true,
      });
      await eventually(
        async () => (await roundRow(number))!.status,
        (status) => status === 'active',
      );
      await timeOut(number);
      state = await next;
    }

    // Teams take turns.
    for (let index = 1; index < explainers.length; index++) {
      expect(explainers[index]!.teamNo).not.toBe(explainers[index - 1]!.teamNo);
    }
    // In each team's two turns of a circle pair, both players explain.
    for (const offset of [0, 1]) {
      const ofTeam = explainers.filter((_, index) => index % 2 === offset);
      for (let pair = 0; pair < ofTeam.length; pair += 2) {
        expect(ofTeam[pair]!.explainerId).not.toBe(ofTeam[pair + 1]!.explainerId);
      }
    }
  }, 30_000);
});
