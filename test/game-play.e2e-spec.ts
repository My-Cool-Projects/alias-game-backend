import { randomUUID } from 'node:crypto';

import { getQueueToken } from '@nestjs/bullmq';

import type { Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import type { Socket } from 'socket.io-client';
import { DataSource } from 'typeorm';

import { ROUND_END_JOB, ROUND_TIMERS_QUEUE } from './../src/game/game.constants.js';
import type {
  GameEnded,
  GameState,
  RoomState,
  RoundEnded,
  ScoreUpdated,
  WordAssigned,
  WordGuessed,
  WordSkipped,
} from './../src/game/game.types.js';
import { REDIS_CLIENT } from './../src/redis/redis.module.js';
import { GamePoolService } from './../src/words/game-pool.service.js';
import { gamePoolKey } from './../src/words/words.constants.js';
import { cleanUp } from './support/database.js';
import { startGameRoom, timerJob, type GameRoomKit, type Player } from './support/game-room.js';
import { send, sleep, stateWhere, waitFor } from './support/game-socket.js';

const WORDS = [
  'Cat',
  'Dog',
  'Owl',
  'Fox',
  'Bee',
  'Ant',
  'Cow',
  'Pig',
  'Rat',
  'Bat',
  'Elk',
  'Emu',
  'Yak',
  'Hen',
  'Ram',
  'Eel',
  'Ape',
  'Gnu',
  'Koi',
  'Jay',
];

// The game loop over the game socket: answers (chat:message), skips, the
// score with its streak bonus, and the end of a game by score after a full
// circle or at once when the words run out. Two instances share PostgreSQL
// and Redis; timers run through the queue.
describe('Game play (e2e)', () => {
  let kit: GameRoomKit;
  let dataSource: DataSource;
  let queue: Queue;
  let pool: GamePoolService;
  let redis: Redis;
  let tinyThemeId: number;
  let singleThemeId: number;
  let alice: Player;
  let bob: Player;
  let carol: Player;
  let dave: Player;
  let eve: Player;

  interface Game {
    code: string;
    roomId: string;
    socketOf: Map<string, Socket>;
    /** The word each explainer has on screen, from word:assigned. */
    wordOf: Map<string, string>;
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

  /** A started game; by default Alice and Bob against Carol and Dave. */
  const startGame = async (
    teams: [Player, 1 | 2][] = [
      [alice, 1],
      [bob, 1],
      [carol, 2],
      [dave, 2],
    ],
    settings: { targetScore?: number; themeId?: number } = {},
  ): Promise<Game> => {
    const { themeId, ...room } = settings;
    const { code, socketOf } = await kit.lobby(teams, room);
    const host = socketOf.get(teams[0]![0].id)!;
    if (themeId !== undefined) {
      expect(await send(host, 'room:settings', { code, themeId })).toEqual({ ok: true });
    }
    const wordOf = new Map<string, string>();
    for (const [userId, socket] of socketOf) {
      socket.on('word:assigned', (word: WordAssigned) => wordOf.set(userId, word.text));
    }
    const state = waitFor<GameState>(host, 'game:state');
    expect(await send(host, 'game:start', { code })).toEqual({ ok: true });
    const [{ id: roomId }] = (await dataSource.query('SELECT "id" FROM "rooms" WHERE "code" = $1', [
      code,
    ])) as [{ id: string }];
    return { code, roomId, socketOf, wordOf, state: await state };
  };

  /** The state of the game now, from room:sync. */
  const sync = async (game: Game) => {
    const socket = game.socketOf.values().next().value!;
    const state = waitFor<GameState>(socket, 'game:state');
    await send(socket, 'room:sync');
    return (game.state = await state);
  };

  const explainerOf = (game: Game) => game.socketOf.get(game.state.round!.explainerId)!;
  /** A guesser of the explaining team. */
  const guesserOf = (game: Game, index = 0) => {
    const { explainerId, teamNo } = game.state.round!;
    const guessers = game.state.players.filter(
      (player) => player.teamNo === teamNo && player.userId !== explainerId,
    );
    return game.socketOf.get(guessers[index]!.userId)!;
  };
  const opponentOf = (game: Game) =>
    game.socketOf.get(
      game.state.players.find((player) => player.teamNo !== game.state.round!.teamNo)!.userId,
    )!;

  /** The explainer starts the round; their first word is on screen. */
  const startRound = async (game: Game) => {
    const explainer = explainerOf(game);
    const word = waitFor<WordAssigned>(explainer, 'word:assigned');
    expect(await send(explainer, 'round:start', { code: game.code })).toEqual({ ok: true });
    await word;
    await sync(game);
  };

  const shownWord = (game: Game) => game.wordOf.get(game.state.round!.explainerId)!;

  /** A guesser names the word on screen; waits for the next word, or the game's end. */
  const guess = async (game: Game, socket = guesserOf(game)) => {
    const explainer = explainerOf(game);
    const next = Promise.race([
      waitFor(explainer, 'word:assigned'),
      waitFor(explainer, 'game:ended'),
    ]);
    expect(
      await send(socket, 'chat:message', {
        code: game.code,
        clientId: randomUUID(),
        text: shownWord(game),
      }),
    ).toEqual({
      ok: true,
    });
    await next;
  };

  /** The round's time runs out, through its timer; the next round, or the game's end, follows. */
  const timeOut = async (game: Game) => {
    const watcher = game.socketOf.values().next().value!;
    const number = game.state.round!.number;
    const next = Promise.race([
      gameStateWhere(watcher, (state) => state.round?.number === number + 1),
      waitFor(watcher, 'game:ended'),
    ]);
    const [rows] = (await dataSource.query(
      `UPDATE "rounds" SET "endsAt" = now() - interval '1 second'
       WHERE "status" = 'active' RETURNING "id"`,
    )) as [{ id: string }[], number];
    await (await timerJob(queue, ROUND_END_JOB, rows[0]!.id))!.promote();
    const result = await next;
    if ((result as GameState).round) game.state = result as GameState;
    return result;
  };

  const scoreOf = (state: GameState, teamNo: number) =>
    state.teams.find((team) => team.teamNo === teamNo)!.score;

  const scoreEvents = async () =>
    (await dataSource.query('SELECT "reason", "delta" FROM "score_events" ORDER BY "id"')) as {
      reason: string;
      delta: number;
    }[];

  beforeAll(async () => {
    kit = await startGameRoom(WORDS);
    dataSource = kit.dataSource;
    queue = kit.first.app.get<Queue>(getQueueToken(ROUND_TIMERS_QUEUE));
    pool = kit.first.app.get(GamePoolService);
    redis = kit.first.app.get<Redis>(REDIS_CLIENT);
    const theme = async (code: string, words: string[]) => {
      const [{ id }] = (await dataSource.query(
        `INSERT INTO "themes" ("code") VALUES ($1) RETURNING "id"`,
        [code],
      )) as [{ id: number }];
      for (const text of words) {
        await dataSource.query(
          `INSERT INTO "words" ("themeId", "language", "text", "textNorm") VALUES ($1, 'en', $2::varchar, lower($2::varchar))`,
          [id, text],
        );
      }
      return id;
    };
    tinyThemeId = await theme('tiny', ['Sun', 'Moon']);
    singleThemeId = await theme('single', ['Star']);
  });

  beforeEach(async () => {
    await queue.obliterate({ force: true });
    await cleanUp(dataSource, 'TRUNCATE "users" CASCADE');
    alice = await kit.insertPlayer('Alice');
    bob = await kit.insertPlayer('Bob');
    carol = await kit.insertPlayer('Carol');
    dave = await kit.insertPlayer('Dave');
    eve = await kit.insertPlayer('Eve');
  });

  afterEach(() => {
    kit.disconnectAll();
  });

  afterAll(async () => {
    await kit.close();
  });

  describe('chat:message (answers)', () => {
    it('scores a right answer, ignoring case and the edges, and shows the next word', async () => {
      const game = await startGame();
      await startRound(game);
      const word = shownWord(game);
      const { teamNo, explainerId } = game.state.round!;
      const guesser = guesserOf(game);
      const all = [...game.socketOf.values()];
      const guessed = all.map((socket) => waitFor<WordGuessed>(socket, 'word:guessed'));
      const scores = all.map((socket) => waitFor<ScoreUpdated>(socket, 'score:updated'));
      const next = waitFor<WordAssigned>(explainerOf(game), 'word:assigned');
      const others = [...game.socketOf.entries()].filter(([userId]) => userId !== explainerId);
      let leaked = 0;
      for (const [, socket] of others) socket.on('word:assigned', () => leaked++);

      expect(
        await send(guesser, 'chat:message', {
          code: game.code,
          clientId: randomUUID(),
          text: ` ${word.toUpperCase()}!`,
        }),
      ).toEqual({ ok: true });

      const guesserId = [...game.socketOf].find(([, socket]) => socket === guesser)![0];
      for (const event of await Promise.all(guessed)) {
        expect(event).toEqual({ code: game.code, number: 1, text: word, guessedBy: guesserId });
      }
      for (const event of await Promise.all(scores)) {
        expect(event.teams.find((team) => team.teamNo === teamNo)!.score).toBe(1);
      }
      const nextWord = await next;
      expect(nextWord.number).toBe(1);
      expect(nextWord.text).not.toBe(word);
      await sleep(100);
      expect(leaked).toBe(0);
      expect(await scoreEvents()).toEqual([{ reason: 'guessed', delta: 1 }]);
    });

    it('tells the guessed words of the round in its snapshots, and no other word', async () => {
      const game = await startGame();
      await startRound(game);
      expect(game.state.round!.guessedWords).toEqual([]);
      const guesserId = [...game.socketOf].find(([, socket]) => socket === guesserOf(game))![0];
      const first = shownWord(game);
      const pushed = gameStateWhere(
        opponentOf(game),
        (state) => state.round!.guessedWords.length > 0,
      );
      await guess(game);
      expect((await pushed).round!.guessedWords).toEqual([{ text: first, guessedBy: guesserId }]);

      const skipped = shownWord(game);
      const next = waitFor<WordAssigned>(explainerOf(game), 'word:assigned');
      expect(await send(explainerOf(game), 'word:skip', { code: game.code })).toEqual({ ok: true });
      await next;
      const last = shownWord(game);
      await guess(game);

      const state = await sync(game);
      expect(state.round!.guessedWords).toEqual([
        { text: first, guessedBy: guesserId },
        { text: last, guessedBy: guesserId },
      ]);
      expect(JSON.stringify(state)).not.toContain(skipped);
      expect(JSON.stringify(state)).not.toContain(shownWord(game));

      await timeOut(game);
      expect(game.state.round).toMatchObject({ number: 2, guessedWords: [] });
    });

    it('changes nothing for a wrong answer', async () => {
      const game = await startGame();
      await startRound(game);
      let guessed = 0;
      for (const socket of game.socketOf.values()) socket.on('word:guessed', () => guessed++);

      expect(
        await send(guesserOf(game), 'chat:message', {
          code: game.code,
          clientId: randomUUID(),
          text: 'zebra',
        }),
      ).toEqual({
        ok: true,
      });

      await sleep(100);
      expect(guessed).toBe(0);
      expect((await sync(game)).version).toBe(1);
      expect(await scoreEvents()).toEqual([]);
    });

    it('takes the first of two right answers at the same time', async () => {
      const game = await startGame([
        [alice, 1],
        [bob, 1],
        [eve, 1],
        [carol, 2],
        [dave, 2],
      ]);
      // Team 1 must play: start again until it does.
      if (game.state.round!.teamNo !== 1) {
        await startRound(game);
        await timeOut(game);
      }
      await startRound(game);
      const text = shownWord(game);
      let guessed = 0;
      game.socketOf.get(carol.id)!.on('word:guessed', () => guessed++);

      const acks = await Promise.all([
        send(guesserOf(game, 0), 'chat:message', { code: game.code, clientId: randomUUID(), text }),
        send(guesserOf(game, 1), 'chat:message', { code: game.code, clientId: randomUUID(), text }),
      ]);

      expect(acks).toEqual([{ ok: true }, { ok: true }]);
      await sleep(200);
      expect(guessed).toBe(1);
      expect(scoreOf(await sync(game), 1)).toBe(1);
    });

    it('scores no answer before the round starts, nor one of the explainer or the other team', async () => {
      const game = await startGame();
      const say = (socket: Socket, text: string) =>
        send(socket, 'chat:message', { code: game.code, clientId: randomUUID(), text });
      // Before the round, everyone writes plain messages: no word is on screen.
      for (const word of WORDS) expect(await say(guesserOf(game), word)).toEqual({ ok: true });
      await startRound(game);

      // The explainer's message is a hint, the other team only reads.
      expect(await say(explainerOf(game), shownWord(game))).toEqual({ ok: true });
      expect(await say(opponentOf(game), shownWord(game))).toEqual({
        ok: false,
        code: 'NOT_YOUR_TURN',
      });
      expect(await scoreEvents()).toEqual([]);
    });

    it('scores no answer after the deadline, by the server clock, before the timer runs', async () => {
      const game = await startGame();
      await startRound(game);
      await dataSource.query(
        `UPDATE "rounds" SET "endsAt" = now() - interval '1 millisecond' WHERE "status" = 'active'`,
      );

      expect(
        await send(guesserOf(game), 'chat:message', {
          code: game.code,
          clientId: randomUUID(),
          text: shownWord(game),
        }),
      ).toEqual({ ok: true });
      expect(await scoreEvents()).toEqual([]);
      expect(await dataSource.query('SELECT "kind", "roundId" FROM "messages"')).toEqual([
        { kind: 'lobby', roundId: null },
      ]);
    });

    it.each([
      ['more than 5 words', 'a b c d e f', 'MAX_WORDS_5'],
      ['more than 64 characters', 'x'.repeat(65), 'MAX_STRING_LENGTH_64'],
      ['nothing but spaces', '   ', 'MUST_NOT_BE_EMPTY'],
    ])('refuses %s', async (_, text, code) => {
      const game = await startGame();
      await startRound(game);

      expect(
        await send(guesserOf(game), 'chat:message', {
          code: game.code,
          clientId: randomUUID(),
          text,
        }),
      ).toEqual({
        ok: false,
        code: 'VALIDATION_FAILED',
        details: [{ field: 'text', code }],
      });
    });

    it('gives the streak bonus once, with the fifth word in a row', async () => {
      const game = await startGame();
      await startRound(game);

      for (let index = 0; index < 7; index++) await guess(game);

      expect(scoreOf(await sync(game), game.state.round!.teamNo)).toBe(8);
      expect((await scoreEvents()).filter(({ reason }) => reason === 'streakBonus')).toEqual([
        { reason: 'streakBonus', delta: 1 },
      ]);
    });
  });

  describe('word:skip', () => {
    it('takes a point, never below 0, shows the next word and puts the skipped one last', async () => {
      const game = await startGame();
      await startRound(game);
      await guess(game);
      const skipped = shownWord(game);
      const explainer = explainerOf(game);
      const all = [...game.socketOf.values()];
      const events = all.map((socket) => waitFor<WordSkipped>(socket, 'word:skipped'));
      const next = waitFor<WordAssigned>(explainer, 'word:assigned');

      expect(await send(explainer, 'word:skip', { code: game.code })).toEqual({ ok: true });

      for (const event of await Promise.all(events)) {
        expect(event).toEqual({ code: game.code, number: 1, skipsUsed: 1 });
        expect(JSON.stringify(event)).not.toContain(skipped);
      }
      expect((await next).text).not.toBe(skipped);
      const state = await sync(game);
      expect(scoreOf(state, state.round!.teamNo)).toBe(0);
      expect(state.round!.skipsUsed).toBe(1);
      // Back at the end of the pool: two words are out (the guessed one, the one on screen).
      const [last] = await redis.lrange(gamePoolKey(game.roomId), -1, -1);
      expect((JSON.parse(last!) as { text: string }).text).toBe(skipped);
      expect(await pool.size(game.roomId)).toBe(WORDS.length - 2);

      // A second skip at 0 still counts, with no point to take.
      await send(explainerOf(game), 'word:skip', { code: game.code });
      await sleep(100);
      expect(await scoreEvents()).toEqual([
        { reason: 'guessed', delta: 1 },
        { reason: 'skip', delta: -1 },
        { reason: 'skip', delta: 0 },
      ]);
    });

    it('skips only the word it names: one guessed or skipped meanwhile changes nothing', async () => {
      const game = await startGame();
      const explainer = explainerOf(game);
      const first = waitFor<WordAssigned>(explainer, 'word:assigned');
      await startRound(game);
      expect(await first).toMatchObject({ number: 1, wordNumber: 1 });
      const skip = (wordNumber?: unknown) =>
        send(explainer, 'word:skip', { code: game.code, wordNumber });
      const changed = { ok: false, code: 'WORD_CHANGED' };

      // The guess comes first, the skip was meant for the guessed word.
      const second = waitFor<WordAssigned>(explainer, 'word:assigned');
      await guess(game);
      expect((await second).wordNumber).toBe(2);
      expect(await skip(1)).toEqual(changed);
      expect((await sync(game)).round!.skipsUsed).toBe(0);
      expect(await scoreEvents()).toEqual([{ reason: 'guessed', delta: 1 }]);

      // Sent twice at once, a skip counts once; the last allowed one too.
      for (const wordNumber of [2, 3, 4]) {
        const next = waitFor<WordAssigned>(explainer, 'word:assigned');
        expect(await Promise.all([skip(wordNumber), skip(wordNumber)])).toEqual(
          expect.arrayContaining([{ ok: true }, changed]),
        );
        expect((await next).wordNumber).toBe(wordNumber + 1);
      }
      expect((await sync(game)).round!.skipsUsed).toBe(3);
      expect(await skip(5)).toEqual({ ok: false, code: 'SKIP_LIMIT' });
    });

    it.each([
      [null, 'MUST_BE_INTEGER'],
      ['1', 'MUST_BE_INTEGER'],
      [1.5, 'MUST_BE_INTEGER'],
      [0, 'OUT_OF_RANGE'],
    ])('refuses %j as the number of a word', async (wordNumber, code) => {
      const game = await startGame();
      await startRound(game);
      expect(await send(explainerOf(game), 'word:skip', { code: game.code, wordNumber })).toEqual({
        ok: false,
        code: 'VALIDATION_FAILED',
        details: [{ field: 'wordNumber', code }],
      });
    });

    it('refuses a fourth skip in a round, and a skip by anyone but the explainer', async () => {
      const game = await startGame();
      await startRound(game);
      expect(await send(guesserOf(game), 'word:skip', { code: game.code })).toEqual({
        ok: false,
        code: 'NOT_EXPLAINER',
      });

      for (let index = 0; index < 3; index++) {
        const next = waitFor(explainerOf(game), 'word:assigned');
        expect(await send(explainerOf(game), 'word:skip', { code: game.code })).toEqual({
          ok: true,
        });
        await next;
      }

      expect(await send(explainerOf(game), 'word:skip', { code: game.code })).toEqual({
        ok: false,
        code: 'SKIP_LIMIT',
      });
      expect((await sync(game)).round!.skipsUsed).toBe(3);
    });
  });

  describe('the end of a game', () => {
    it('waits for the full circle, then ends by score: the room is back in its lobby', async () => {
      const game = await startGame(undefined, { targetScore: 10 });
      const leader = game.state.round!.teamNo;
      await startRound(game);
      // 9 words, the fifth with the bonus: 10 points.
      for (let index = 0; index < 9; index++) await guess(game);
      expect(scoreOf(await sync(game), leader)).toBe(10);

      // The other team has not played: the game goes on.
      await timeOut(game);
      expect(game.state.round).toMatchObject({ number: 2, status: 'ready' });
      await startRound(game);
      const all = [...game.socketOf.values()];
      const ended = all.map((socket) => waitFor<GameEnded>(socket, 'game:ended'));
      const summaries = all.map((socket) => waitFor<RoundEnded>(socket, 'round:ended'));
      const lobby = stateWhere(all[0]!, (state: RoomState) => state.status === 'lobby');

      await timeOut(game);

      expect((await Promise.all(summaries))[0]).toMatchObject({ number: 2, points: 0 });
      for (const event of await Promise.all(ended)) {
        expect(event).toEqual({
          code: game.code,
          reason: 'score',
          winnerTeam: leader,
          teams: [
            { teamNo: 1, score: leader === 1 ? 10 : 0 },
            { teamNo: 2, score: leader === 2 ? 10 : 0 },
          ],
        });
      }
      expect((await lobby).players).toHaveLength(4);
      const [row] = (await dataSource.query('SELECT "status", "winnerTeam" FROM "games"')) as [
        { status: string; winnerTeam: number },
      ];
      expect(row).toEqual({ status: 'finished', winnerTeam: leader });
      expect(await pool.size(game.roomId)).toBe(0);

      // A new game in the room gets every word again.
      const host = game.socketOf.get(alice.id)!;
      expect(await send(host, 'game:start', { code: game.code })).toEqual({ ok: true });
      expect(await pool.size(game.roomId)).toBe(WORDS.length);
    }, 30_000);

    it('waits for the other team when the target is reached mid-circle, later in the game', async () => {
      const game = await startGame(undefined, { targetScore: 10 });
      const first = game.state.round!.teamNo;
      for (let round = 1; round <= 2; round++) {
        await startRound(game);
        await timeOut(game);
      }
      // Round 3, the first team's second turn: it reaches the target.
      await startRound(game);
      for (let index = 0; index < 9; index++) await guess(game);
      await timeOut(game);

      expect(game.state.round).toMatchObject({ number: 4, teamNo: first === 1 ? 2 : 1 });
      const ended = waitFor<GameEnded>(game.socketOf.get(alice.id)!, 'game:ended');
      await startRound(game);
      await timeOut(game);
      expect(await ended).toMatchObject({ reason: 'score', winnerTeam: first });
    }, 30_000);

    it('plays one more full circle on a tie at the target', async () => {
      const game = await startGame(undefined, { targetScore: 10 });
      const first = game.state.round!.teamNo;
      for (let round = 1; round <= 2; round++) {
        await startRound(game);
        for (let index = 0; index < 9; index++) await guess(game);
        await timeOut(game);
      }
      // 10 : 10 after the circle: round 3 is ready.
      expect(game.state.round).toMatchObject({ number: 3, teamNo: first, status: 'ready' });

      await startRound(game);
      await timeOut(game);
      await startRound(game);
      await guess(game);
      const ended = waitFor<GameEnded>(game.socketOf.get(alice.id)!, 'game:ended');
      await timeOut(game);

      expect(await ended).toMatchObject({ reason: 'score', winnerTeam: first === 1 ? 2 : 1 });
    }, 30_000);

    it('ends at once, mid-round, when the last word is guessed', async () => {
      const game = await startGame(undefined, { themeId: tinyThemeId });
      await startRound(game);
      const teamNo = game.state.round!.teamNo;
      const ended = waitFor<GameEnded>(game.socketOf.get(alice.id)!, 'game:ended');
      const summary = waitFor<RoundEnded>(game.socketOf.get(alice.id)!, 'round:ended');

      await guess(game);
      await guess(game);

      expect(await summary).toMatchObject({ number: 1, points: 2 });
      expect(await ended).toMatchObject({ reason: 'noWords', winnerTeam: teamNo });
      const [{ status }] = (await dataSource.query('SELECT "status" FROM "rounds"')) as [
        { status: string },
      ];
      expect(status).toBe('finished');
    });

    it('shows a skipped word again in its round once the others are out', async () => {
      const game = await startGame(undefined, { themeId: tinyThemeId });
      await startRound(game);
      const skipped = shownWord(game);
      const explainer = explainerOf(game);
      const next = waitFor<WordAssigned>(explainer, 'word:assigned');
      expect(await send(explainer, 'word:skip', { code: game.code })).toEqual({ ok: true });
      const other = (await next).text;
      expect(other).not.toBe(skipped);
      const again = waitFor<WordAssigned>(explainer, 'word:assigned');
      const summary = waitFor<RoundEnded>(game.socketOf.get(alice.id)!, 'round:ended');
      const ended = waitFor<GameEnded>(game.socketOf.get(alice.id)!, 'game:ended');

      // The other word is guessed: only the skipped one is left, back on the screen.
      await guess(game);
      expect((await again).text).toBe(skipped);
      await guess(game);

      expect(await ended).toMatchObject({
        reason: 'noWords',
        winnerTeam: game.state.round!.teamNo,
      });
      // Shown twice, so listed twice, in order.
      expect((await summary).words).toEqual([
        { text: skipped, result: 'skipped' },
        { text: other, result: 'guessed' },
        { text: skipped, result: 'guessed' },
      ]);
    });

    it('counts a skip of the only word left and ends at once: equal scores are a draw', async () => {
      const game = await startGame(undefined, { themeId: singleThemeId });
      await startRound(game);
      const ended = waitFor<GameEnded>(game.socketOf.get(alice.id)!, 'game:ended');

      expect(await send(explainerOf(game), 'word:skip', { code: game.code })).toEqual({ ok: true });

      expect(await ended).toEqual({
        code: game.code,
        reason: 'noWords',
        winnerTeam: null,
        teams: [
          { teamNo: 1, score: 0 },
          { teamNo: 2, score: 0 },
        ],
      });
      expect(await scoreEvents()).toEqual([{ reason: 'skip', delta: 0 }]);
    });
  });
});
