import { randomUUID } from 'node:crypto';

import type { Socket } from 'socket.io-client';
import { DataSource } from 'typeorm';

import type { ChatHistory, ChatMessage } from './../src/chat/chat.types.js';
import type { GameEnded, GameState, WordAssigned } from './../src/game/game.types.js';
import { cleanUp } from './support/database.js';
import { startGameRoom, type GameRoomKit, type Player } from './support/game-room.js';
import { eventually, send, sleep, waitFor } from './support/game-socket.js';

const WORDS = ['Cat', 'Dog', 'Owl', 'Fox', 'Bee', 'Ant', 'Cow', 'Pig'];

// The room's chat history (chat:history): on room:sync and to who joins, the
// latest 50 messages of the running game, or in the lobby since the last
// game ended. Two instances share PostgreSQL and Redis.
describe('Chat history (e2e)', () => {
  let kit: GameRoomKit;
  let dataSource: DataSource;
  let singleThemeId: number;
  let alice: Player;
  let bob: Player;
  let carol: Player;
  let dave: Player;
  let eve: Player;

  const TEAMS: [() => Player, 1 | 2][] = [
    [() => alice, 1],
    [() => bob, 1],
    [() => carol, 2],
    [() => dave, 2],
  ];

  const openRoom = async () => await kit.lobby(TEAMS.map(([player, teamNo]) => [player(), teamNo]));

  const say = (socket: Socket, code: string, text: string) =>
    send(socket, 'chat:message', { code, clientId: randomUUID(), text });

  /** Says each text in turn and waits until the speaker got it back. */
  const sayAll = async (socket: Socket, code: string, texts: string[]) => {
    for (const text of texts) {
      const heard = waitFor<ChatMessage>(socket, 'chat:message');
      expect(await say(socket, code, text)).toEqual({ ok: true });
      await heard;
    }
  };

  /** The events room:sync sends this socket, in order, and the history among them. */
  const sync = async (socket: Socket) => {
    await sleep(150); // The broadcasts of what came before, from both instances.
    const events: string[] = [];
    const record = (event: string) => events.push(event);
    socket.onAny(record);
    const history = waitFor<ChatHistory>(socket, 'chat:history');
    expect(await send(socket, 'room:sync')).toEqual({ ok: true });
    const result = await history;
    await sleep(100);
    socket.offAny(record);
    return { events, history: result, texts: result.messages.map((message) => message.text) };
  };

  /** Waits until the running game and its round have this status. */
  const statusIs = async (status: 'active' | 'paused') => {
    const read = async () =>
      (await dataSource.query(
        `SELECT "game"."status" AS "game", "round"."status" AS "round" FROM "games" "game"
         JOIN "rounds" "round" ON "round"."gameId" = "game"."id" AND "round"."status" IN ('active', 'paused')`,
      )) as { game: string; round: string }[];
    expect(
      await eventually(read, (rows) => rows[0]?.game === status && rows[0].round === status),
    ).toEqual([{ game: status, round: status }]);
  };

  const startGame = async (code: string, host: Socket) => {
    const state = waitFor<GameState>(host, 'game:state');
    expect(await send(host, 'game:start', { code })).toEqual({ ok: true });
    return await state;
  };

  beforeAll(async () => {
    kit = await startGameRoom(WORDS);
    dataSource = kit.dataSource;
    const [{ id }] = (await dataSource.query(
      `INSERT INTO "themes" ("code") VALUES ('single') RETURNING "id"`,
    )) as [{ id: number }];
    await dataSource.query(
      `INSERT INTO "words" ("themeId", "language", "text", "textNorm") VALUES ($1, 'en', 'Star', 'star')`,
      [id],
    );
    singleThemeId = id;
  });

  beforeEach(async () => {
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

  it('comes with room:sync after room:state, oldest message first', async () => {
    const { code, socketOf } = await openRoom();
    await sayAll(socketOf.get(alice.id)!, code, ['one', 'two']);
    await sayAll(socketOf.get(carol.id)!, code, ['three']);

    const { events, history, texts } = await sync(socketOf.get(bob.id)!);

    expect(events).toEqual(['room:state', 'chat:history']);
    expect(texts).toEqual(['one', 'two', 'three']);
    expect(history.code).toBe(code);
    expect(history.messages[2]).toEqual({
      code,
      id: expect.any(String) as string,
      clientId: expect.any(String) as string,
      userId: carol.id,
      kind: 'lobby',
      text: 'three',
      number: null,
      createdAt: expect.any(String) as string,
    });
  });

  it('holds the latest 50 messages, of this room only', async () => {
    const { code, socketOf } = await openRoom();
    const [{ id: roomId }] = (await dataSource.query('SELECT "id" FROM "rooms" WHERE "code" = $1', [
      code,
    ])) as [{ id: string }];
    await dataSource.query(
      `INSERT INTO "messages" ("roomId", "userId", "clientId", "kind", "body")
       SELECT $1, $2, gen_random_uuid(), 'lobby', 'm' || n FROM generate_series(1, 55) AS n`,
      [roomId, alice.id],
    );
    // Another room's chat stays there.
    const other = await kit
      .rest(eve, '/rooms')
      .send({ language: 'en', themeId: kit.themeId, roundSeconds: 60 });
    await sayAll(await kit.connect(eve), (other.body as { code: string }).code, ['elsewhere']);

    const { texts } = await sync(socketOf.get(bob.id)!);

    expect(texts).toEqual(Array.from({ length: 50 }, (_, index) => `m${index + 6}`));
  });

  it('goes to every socket of a player who joins, and to nobody else', async () => {
    const { code, socketOf } = await openRoom();
    await sayAll(socketOf.get(alice.id)!, code, ['before eve']);
    const eveSockets = [await kit.connect(eve), await kit.connect(eve, kit.second)];
    let othersGot = 0;
    for (const socket of socketOf.values()) socket.on('chat:history', () => othersGot++);
    const histories = eveSockets.map((socket) => waitFor<ChatHistory>(socket, 'chat:history'));

    await kit.rest(eve, `/rooms/${code}/join`).expect(200);

    for (const history of await Promise.all(histories)) {
      expect(history.messages.map((message) => message.text)).toEqual(['before eve']);
    }
    await sleep(100);
    expect(othersGot).toBe(0);
  });

  it('starts with the game, keeps its hints for a player who comes back, and ends with it', async () => {
    const { code, socketOf } = await openRoom();
    const host = socketOf.get(alice.id)!;
    expect(await send(host, 'room:settings', { code, themeId: singleThemeId })).toEqual({
      ok: true,
    });
    await sayAll(host, code, ['in the lobby']);
    const state = await startGame(code, host);
    const { explainerId, teamNo } = state.round!;
    const explainer = socketOf.get(explainerId)!;
    const guesserId = state.players.find(
      (player) => player.teamNo === teamNo && player.userId !== explainerId,
    )!.userId;
    const opponentId = state.players.find((player) => player.teamNo !== teamNo)!.userId;

    // The lobby's chat is not part of the game's.
    expect((await sync(explainer)).texts).toEqual([]);
    await sayAll(explainer, code, ['good luck']);
    const word = waitFor<WordAssigned>(explainer, 'word:assigned');
    expect(await send(explainer, 'round:start', { code })).toEqual({ ok: true });
    await word;
    await sayAll(explainer, code, ['it shines at night']);

    // An opponent leaves, which pauses the game (their team is short of
    // players), and comes back: the game's chat is still there.
    const opponent = socketOf.get(opponentId)!;
    expect(await send(opponent, 'room:leave', { code })).toEqual({ ok: true });
    await statusIs('paused');
    const back = waitFor<ChatHistory>(opponent, 'chat:history');
    expect(await send(opponent, 'room:join', { code })).toEqual({ ok: true });
    const history = await back;
    await statusIs('active');
    expect(history.messages.map(({ text, kind, number }) => ({ text, kind, number }))).toEqual([
      { text: 'good luck', kind: 'lobby', number: null },
      { text: 'it shines at night', kind: 'explanation', number: 1 },
    ]);

    // The only word is guessed: the game ends, the lobby's chat starts again.
    const ended = waitFor<GameEnded>(host, 'game:ended');
    await sayAll(socketOf.get(guesserId)!, code, ['star']);
    expect((await ended).reason).toBe('noWords');
    await sleep(100);
    expect((await sync(host)).texts).toEqual([]);
    await sayAll(host, code, ['again?']);
    expect((await sync(socketOf.get(bob.id)!)).texts).toEqual(['again?']);
  }, 20_000);

  it('comes before game:state on room:sync during a game', async () => {
    const { code, socketOf } = await openRoom();
    await startGame(code, socketOf.get(alice.id)!);

    const { events } = await sync(socketOf.get(dave.id)!);

    expect(events.slice(0, 3)).toEqual(['room:state', 'chat:history', 'game:state']);
  });
});
