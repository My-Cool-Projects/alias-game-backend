import { randomUUID } from 'node:crypto';

import type { Redis } from 'ioredis';
import type { Socket } from 'socket.io-client';
import { DataSource } from 'typeorm';

import type { ChatMessage } from './../src/chat/chat.types.js';
import type { GameState, WordAssigned } from './../src/game/game.types.js';
import { REDIS_CLIENT } from './../src/redis/redis.module.js';
import { gamePoolKey } from './../src/words/words.constants.js';
import { cleanUp } from './support/database.js';
import { startGameRoom, type GameRoomKit, type Player } from './support/game-room.js';
import { send, sleep, waitFor } from './support/game-socket.js';

// The rate limits are off in the other suites (vitest.config.e2e.ts). Hoisted
// above the imports, so the configuration is validated with this value.
vi.hoisted(() => {
  vi.stubEnv('THROTTLE_ENABLED', 'true');
});

const WORDS = ['Cat', 'Dog', 'Owl', 'Fox', 'Bee', 'Ant', 'Cow', 'Pig'];

// The room's chat over the game socket (game rules, section 6): who may write
// what in the lobby, in a round and between rounds, the limits, a message
// sent again, and the rate limit. Two instances share PostgreSQL and Redis.
describe('Chat (e2e)', () => {
  let kit: GameRoomKit;
  let dataSource: DataSource;
  let redis: Redis;
  let alice: Player;
  let bob: Player;
  let carol: Player;
  let dave: Player;
  let eve: Player;

  interface Room {
    code: string;
    socketOf: Map<string, Socket>;
    /** The chat:message events each player's socket got, in order. */
    heard: Map<string, ChatMessage[]>;
  }

  interface Game extends Room {
    state: GameState;
    /** The word each explainer has on screen, from word:assigned. */
    wordOf: Map<string, string>;
  }

  const say = (socket: Socket, code: string, text: string, clientId: string = randomUUID()) =>
    send(socket, 'chat:message', { code, clientId, text });

  /** A lobby of Alice and Bob in team 1, Carol and Dave in team 2. */
  const openRoom = async (): Promise<Room> => {
    const { code, socketOf } = await kit.lobby([
      [alice, 1],
      [bob, 1],
      [carol, 2],
      [dave, 2],
    ]);
    const heard = new Map<string, ChatMessage[]>();
    for (const [userId, socket] of socketOf) {
      const messages: ChatMessage[] = [];
      heard.set(userId, messages);
      socket.on('chat:message', (message: ChatMessage) => messages.push(message));
    }
    return { code, socketOf, heard };
  };

  /** Every player got these messages, in this order. */
  const expectHeard = async (room: Room, texts: string[]) => {
    await sleep(150);
    for (const messages of room.heard.values()) {
      expect(messages.map((message) => message.text)).toEqual(texts);
    }
  };

  const startGame = async (): Promise<Game> => {
    const room = await openRoom();
    const wordOf = new Map<string, string>();
    for (const [userId, socket] of room.socketOf) {
      socket.on('word:assigned', (word: WordAssigned) => wordOf.set(userId, word.text));
    }
    const host = room.socketOf.get(alice.id)!;
    const state = waitFor<GameState>(host, 'game:state');
    expect(await send(host, 'game:start', { code: room.code })).toEqual({ ok: true });
    return { ...room, state: await state, wordOf };
  };

  const explainerOf = (game: Game) => game.socketOf.get(game.state.round!.explainerId)!;
  const guesserOf = (game: Game) => {
    const { explainerId, teamNo } = game.state.round!;
    const guesser = game.state.players.find(
      (player) => player.teamNo === teamNo && player.userId !== explainerId,
    )!;
    return game.socketOf.get(guesser.userId)!;
  };
  const opponentIdOf = (game: Game) =>
    game.state.players.find((player) => player.teamNo !== game.state.round!.teamNo)!.userId;
  const opponentOf = (game: Game) => game.socketOf.get(opponentIdOf(game))!;
  const shownWord = (game: Game) => game.wordOf.get(game.state.round!.explainerId)!;

  const startRound = async (game: Game) => {
    const explainer = explainerOf(game);
    const word = waitFor<WordAssigned>(explainer, 'word:assigned');
    const state = waitFor<GameState>(explainer, 'game:state');
    expect(await send(explainer, 'round:start', { code: game.code })).toEqual({ ok: true });
    await word;
    game.state = await state;
  };

  const storedMessages = async () =>
    (await dataSource.query(
      'SELECT "userId", "kind", "body", "roundId" IS NOT NULL AS "inRound" FROM "messages" ORDER BY "id"',
    )) as { userId: string; kind: string; body: string; inRound: boolean }[];

  const scoreEvents = async () =>
    (await dataSource.query('SELECT "reason" FROM "score_events" ORDER BY "id"')) as {
      reason: string;
    }[];

  beforeAll(async () => {
    kit = await startGameRoom(WORDS);
    dataSource = kit.dataSource;
    redis = kit.first.app.get<Redis>(REDIS_CLIENT);
  });

  beforeEach(async () => {
    // Sign-ins of the players count against the address's limit too.
    const keys = await redis.keys('throttle:*');
    if (keys.length > 0) await redis.del(...keys);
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

  describe('in the lobby', () => {
    it('delivers a message of a player to the whole room, on both instances', async () => {
      const room = await openRoom();
      const clientId = randomUUID();

      expect(await say(room.socketOf.get(alice.id)!, room.code, ' hello ', clientId)).toEqual({
        ok: true,
      });
      expect(await say(room.socketOf.get(dave.id)!, room.code, 'hi')).toEqual({ ok: true });

      await expectHeard(room, ['hello', 'hi']);
      const [first, second] = room.heard.get(bob.id)!;
      expect(first).toEqual({
        code: room.code,
        id: expect.any(String) as string,
        clientId,
        userId: alice.id,
        kind: 'lobby',
        text: 'hello',
        number: null,
        createdAt: expect.any(String) as string,
      });
      expect(BigInt(second!.id)).toBeGreaterThan(BigInt(first!.id));
      expect(await storedMessages()).toEqual([
        { userId: alice.id, kind: 'lobby', body: 'hello', inRound: false },
        { userId: dave.id, kind: 'lobby', body: 'hi', inRound: false },
      ]);
    });

    it('refuses a user who is not a player of the room', async () => {
      const room = await openRoom();
      const outsider = await kit.connect(eve);

      expect(await say(outsider, room.code, 'hello')).toEqual({ ok: false, code: 'NOT_IN_ROOM' });
      await expectHeard(room, []);
    });

    it.each([
      ['no clientId', { text: 'hello' }, 'clientId', 'INVALID_CLIENT_ID'],
      [
        'a clientId that is no UUID',
        { clientId: '42', text: 'hello' },
        'clientId',
        'INVALID_CLIENT_ID',
      ],
      [
        'more than 1000 characters',
        { clientId: randomUUID(), text: 'x'.repeat(1001) },
        'text',
        'MAX_STRING_LENGTH_1000',
      ],
      ['nothing but spaces', { clientId: randomUUID(), text: '  ' }, 'text', 'MUST_NOT_BE_EMPTY'],
    ])('refuses %s', async (_, data, field, code) => {
      const room = await openRoom();

      expect(
        await send(room.socketOf.get(alice.id)!, 'chat:message', { code: room.code, ...data }),
      ).toEqual({ ok: false, code: 'VALIDATION_FAILED', details: [{ field, code }] });
      expect(await storedMessages()).toEqual([]);
    });
  });

  describe('in a game', () => {
    it('lets every player write plain messages while the round waits, with no new snapshot', async () => {
      const game = await startGame();
      await sleep(200); // The snapshots of the start, from both instances.
      let snapshots = 0;
      opponentOf(game).on('game:state', () => snapshots++);

      expect(await say(opponentOf(game), game.code, 'good luck')).toEqual({ ok: true });
      expect(await say(explainerOf(game), game.code, 'thanks')).toEqual({ ok: true });

      await expectHeard(game, ['good luck', 'thanks']);
      expect(snapshots).toBe(0);
      expect((await storedMessages()).map(({ kind }) => kind)).toEqual(['lobby', 'lobby']);
    });

    it('takes hints of the explainer and answers of their team, while the other team reads', async () => {
      const game = await startGame();
      await startRound(game);
      const hint = `a pet ${'.'.repeat(994)}`;

      expect(await say(explainerOf(game), game.code, hint)).toEqual({ ok: true });
      expect(await say(guesserOf(game), game.code, 'zebra')).toEqual({ ok: true });
      expect(await say(opponentOf(game), game.code, 'zebra')).toEqual({
        ok: false,
        code: 'NOT_YOUR_TURN',
      });

      await expectHeard(game, [hint, 'zebra']);
      const [explanation, answer] = game.heard.get(opponentIdOf(game))!;
      expect(explanation).toMatchObject({ kind: 'explanation', number: 1 });
      expect(answer).toMatchObject({ kind: 'answer', number: 1 });
      expect(await storedMessages()).toEqual([
        { userId: game.state.round!.explainerId, kind: 'explanation', body: hint, inRound: true },
        expect.objectContaining({ kind: 'answer', body: 'zebra', inRound: true }) as object,
      ]);
      expect(await scoreEvents()).toEqual([]);
    });

    it.each([
      ['more than 5 words', 'a b c d e f', 'MAX_WORDS_5'],
      ['more than 64 characters', 'x'.repeat(65), 'MAX_STRING_LENGTH_64'],
    ])('refuses an answer of %s, and stores nothing', async (_, text, code) => {
      const game = await startGame();
      await startRound(game);

      expect(await say(guesserOf(game), game.code, text)).toEqual({
        ok: false,
        code: 'VALIDATION_FAILED',
        details: [{ field: 'text', code }],
      });
      expect(await storedMessages()).toEqual([]);
    });

    it('shows a right answer in the chat before word:guessed', async () => {
      const game = await startGame();
      await startRound(game);
      await sleep(200); // The snapshots of the round's start, from both instances.
      const watcher = opponentOf(game);
      const events: string[] = [];
      for (const event of ['chat:message', 'word:guessed', 'score:updated', 'game:state']) {
        watcher.on(event, () => events.push(event));
      }

      expect(await say(guesserOf(game), game.code, shownWord(game))).toEqual({ ok: true });

      await sleep(200);
      expect(events).toEqual(['chat:message', 'word:guessed', 'score:updated', 'game:state']);
      expect(await scoreEvents()).toEqual([{ reason: 'guessed' }]);
    });
  });

  describe('a message sent again', () => {
    it('is acknowledged, and neither stored nor delivered twice', async () => {
      const room = await openRoom();
      const socket = room.socketOf.get(alice.id)!;
      const clientId = randomUUID();

      expect(await say(socket, room.code, 'hello', clientId)).toEqual({ ok: true });
      expect(await say(socket, room.code, 'hello', clientId)).toEqual({ ok: true });

      await expectHeard(room, ['hello']);
      expect(await storedMessages()).toHaveLength(1);
    });

    it('scores a right answer once, also when both copies come at the same time', async () => {
      const game = await startGame();
      await startRound(game);
      const word = shownWord(game);
      const clientId = randomUUID();

      const acks = await Promise.all([
        say(guesserOf(game), game.code, word, clientId),
        say(guesserOf(game), game.code, word, clientId),
      ]);

      expect(acks).toEqual([{ ok: true }, { ok: true }]);
      await expectHeard(game, [word]);
      expect(await scoreEvents()).toEqual([{ reason: 'guessed' }]);
    });

    it('is not checked again as an answer once its text is the word on screen', async () => {
      const game = await startGame();
      await startRound(game);
      const [{ id: roomId }] = (await dataSource.query(
        'SELECT "id" FROM "rooms" WHERE "code" = $1',
        [game.code],
      )) as [{ id: string }];
      const next = (JSON.parse((await redis.lindex(gamePoolKey(roomId), 0))!) as { text: string })
        .text;
      const clientId = randomUUID();
      // Wrong now: the next word is not on screen yet.
      expect(await say(guesserOf(game), game.code, next, clientId)).toEqual({ ok: true });
      const shown = waitFor<WordAssigned>(explainerOf(game), 'word:assigned');
      expect(await say(guesserOf(game), game.code, shownWord(game))).toEqual({ ok: true });
      expect((await shown).text).toBe(next);

      expect(await say(guesserOf(game), game.code, next, clientId)).toEqual({ ok: true });

      expect(await scoreEvents()).toEqual([{ reason: 'guessed' }]);
    });

    it('is still the same message for another user', async () => {
      const room = await openRoom();
      const clientId = randomUUID();

      expect(await say(room.socketOf.get(alice.id)!, room.code, 'one', clientId)).toEqual({
        ok: true,
      });
      expect(await say(room.socketOf.get(bob.id)!, room.code, 'two', clientId)).toEqual({
        ok: true,
      });

      await expectHeard(room, ['one', 'two']);
    });
  });

  describe('the rate limit', () => {
    it('refuses a sixth message in 5 seconds, on any socket of the user, with the time to retry', async () => {
      const room = await openRoom();
      const first = room.socketOf.get(alice.id)!;
      const second = await kit.connect(alice, kit.second);

      for (let index = 0; index < 5; index++) {
        expect(await say(index % 2 === 0 ? first : second, room.code, `m${index}`)).toEqual({
          ok: true,
        });
      }
      const refused = (await say(second, room.code, 'm5')) as {
        ok: false;
        code: string;
        details: { retryAfterMs: number };
      };

      expect(refused).toEqual({
        ok: false,
        code: 'CHAT_RATE_LIMITED',
        details: { retryAfterMs: expect.any(Number) as number },
      });
      expect(refused.details.retryAfterMs).toBeGreaterThan(0);
      expect(refused.details.retryAfterMs).toBeLessThanOrEqual(5_000);
      // Another player still writes.
      expect(await say(room.socketOf.get(bob.id)!, room.code, 'bob')).toEqual({ ok: true });
      await expectHeard(room, ['m0', 'm1', 'm2', 'm3', 'm4', 'bob']);
    });

    it('takes messages again once the window ends', async () => {
      const room = await openRoom();
      const socket = room.socketOf.get(alice.id)!;
      for (let index = 0; index < 5; index++) await say(socket, room.code, `m${index}`);
      const refused = (await say(socket, room.code, 'late')) as {
        details: { retryAfterMs: number };
      };

      await sleep(refused.details.retryAfterMs + 50);

      expect(await say(socket, room.code, 'again')).toEqual({ ok: true });
    }, 15_000);
  });
});
