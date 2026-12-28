import { randomUUID } from 'node:crypto';

import { getQueueToken } from '@nestjs/bullmq';

import type { Queue } from 'bullmq';
import type { Socket } from 'socket.io-client';
import { DataSource } from 'typeorm';

import type { ChatHistory, ChatMessage } from './../src/chat/chat.types.js';
import { ROUND_END_JOB, ROUND_TIMERS_QUEUE } from './../src/game/game.constants.js';
import type {
  GameEnded,
  GameState,
  RoomState,
  RoundEnded,
  WordAssigned,
} from './../src/game/game.types.js';
import { cleanUp } from './support/database.js';
import { startGameRoom, timerJob, type GameRoomKit, type Player } from './support/game-room.js';
import { send, sleep, stateWhere, waitFor } from './support/game-socket.js';

const WORDS = Array.from({ length: 30 }, (_, index) => `Word${index + 1}`);

// A whole game, 2 on 2, over the game socket only (the host creates the room
// over REST): the lobby, both teams' rounds with hints, answers, a skip and
// the chat, the end by score after the full circle, and the room back in its
// lobby with a fresh chat. The four players are spread over two instances.
describe('A game, 2 on 2 (e2e)', () => {
  let kit: GameRoomKit;
  let dataSource: DataSource;
  let queue: Queue;

  const say = (socket: Socket, code: string, text: string) =>
    send(socket, 'chat:message', { code, clientId: randomUUID(), text });

  beforeAll(async () => {
    kit = await startGameRoom(WORDS);
    dataSource = kit.dataSource;
    queue = kit.first.app.get<Queue>(getQueueToken(ROUND_TIMERS_QUEUE));
    await queue.obliterate({ force: true });
    await cleanUp(dataSource, 'TRUNCATE "users" CASCADE');
  });

  afterAll(async () => {
    await kit.close();
  });

  it('is played from the lobby to its end by score, and the room plays again', async () => {
    const [alice, bob, carol, dave] = await Promise.all(
      ['Alice', 'Bob', 'Carol', 'Dave'].map((nickname) => kit.insertPlayer(nickname)),
    );
    const players: Player[] = [alice!, bob!, carol!, dave!];
    const teamOf = new Map([
      [alice!.id, 1],
      [bob!.id, 1],
      [carol!.id, 2],
      [dave!.id, 2],
    ]);

    // The lobby: the host's room, three joins and four team picks over the socket.
    const { body } = await kit
      .rest(alice!, '/rooms')
      .send({ language: 'en', themeId: kit.themeId, roundSeconds: 60, targetScore: 10 })
      .expect(201);
    const { code } = body as { code: string };
    const socketOf = new Map<string, Socket>();
    for (const [index, player] of players.entries()) {
      socketOf.set(player.id, await kit.connect(player, index % 2 === 0 ? kit.first : kit.second));
    }
    const socket = (player: Player | string) =>
      socketOf.get(typeof player === 'string' ? player : player.id)!;
    for (const player of [bob!, carol!, dave!]) {
      expect(await send(socket(player), 'room:join', { code })).toEqual({ ok: true });
    }
    for (const player of players) {
      expect(
        await send(socket(player), 'team:join', { code, teamNo: teamOf.get(player.id) }),
      ).toEqual({
        ok: true,
      });
    }
    await stateWhere(socket(alice!), (state) => state.players.every((player) => player.teamNo));
    const lobbyChat = players.map((player) => waitFor<ChatMessage>(socket(player), 'chat:message'));
    expect(await say(socket(dave!), code, 'ready?')).toEqual({ ok: true });
    for (const message of await Promise.all(lobbyChat)) expect(message.text).toBe('ready?');

    // Who hears what: the chat of every socket, the words of every socket.
    const heard = new Map<string, ChatMessage[]>();
    const wordsOf = new Map<string, string[]>();
    for (const [userId, playerSocket] of socketOf) {
      heard.set(userId, []);
      wordsOf.set(userId, []);
      playerSocket.on('chat:message', (message: ChatMessage) => heard.get(userId)!.push(message));
      playerSocket.on('word:assigned', (word: WordAssigned) =>
        wordsOf.get(userId)!.push(word.text),
      );
    }
    const host = socket(alice!);
    const started = waitFor<GameState>(host, 'game:state');
    expect(await send(host, 'game:start', { code })).toEqual({ ok: true });
    let state = await started;
    // The lobby's chat is not the game's.
    const synced = waitFor<ChatHistory>(socket(bob!), 'chat:history');
    expect(await send(socket(bob!), 'room:sync')).toEqual({ ok: true });
    expect((await synced).messages).toEqual([]);

    /** The open round's people, from the latest snapshot. */
    const roles = () => {
      const { explainerId, teamNo } = state.round!;
      const team = state.players.filter((player) => player.teamNo === teamNo);
      return {
        explainer: socket(explainerId),
        explainerId,
        guesser: socket(team.find((player) => player.userId !== explainerId)!.userId),
        opponents: state.players
          .filter((player) => player.teamNo !== teamNo)
          .map((player) => socket(player.userId)),
        teamNo,
      };
    };
    const shown = () => wordsOf.get(state.round!.explainerId)!.at(-1)!;
    const startRound = async () => {
      const { explainer } = roles();
      const word = waitFor<WordAssigned>(explainer, 'word:assigned');
      const snapshot = waitFor<GameState>(explainer, 'game:state');
      expect(await send(explainer, 'round:start', { code })).toEqual({ ok: true });
      await word;
      state = await snapshot;
    };
    const guess = async () => {
      const { explainer, guesser } = roles();
      const next = Promise.race([
        waitFor(explainer, 'word:assigned'),
        waitFor(explainer, 'game:ended'),
      ]);
      expect(await say(guesser, code, shown())).toEqual({ ok: true });
      await next;
    };
    /** The round's time runs out, through its timer. */
    const timeOut = async () => {
      const ended = waitFor<RoundEnded>(host, 'round:ended');
      const [rows] = (await dataSource.query(
        `UPDATE "rounds" SET "endsAt" = now() - interval '1 second'
         WHERE "status" = 'active' RETURNING "id"`,
      )) as [{ id: string }[], number];
      await (await timerJob(queue, ROUND_END_JOB, rows[0]!.id))!.promote();
      return await ended;
    };

    // Round 1: a hint, a wrong answer, the other team kept out, a skip, then
    // ten words in a row (the fifth gives the streak bonus).
    await startRound();
    const first = roles();
    for (const opponent of first.opponents) {
      expect(await say(opponent, code, shown())).toEqual({ ok: false, code: 'NOT_YOUR_TURN' });
    }
    expect(await say(first.explainer, code, 'you sleep on it')).toEqual({ ok: true });
    expect(await say(first.guesser, code, 'pillow')).toEqual({ ok: true });
    const skipped = waitFor(first.explainer, 'word:assigned');
    expect(await send(first.explainer, 'word:skip', { code })).toEqual({ ok: true });
    await skipped;
    for (let word = 0; word < 10; word++) await guess();
    // Only the explainer saw words.
    for (const [userId, words] of wordsOf) {
      expect(words.length > 0).toBe(userId === first.explainerId);
    }

    // At 11 points the team is past the target, but the other team plays its round first.
    let summary = await timeOut();
    expect(summary).toMatchObject({
      number: 1,
      teamNo: first.teamNo,
      reason: 'timeUp',
      points: 11,
    });
    expect(summary.words.map((word) => word.result)).toEqual([
      'skipped',
      ...Array<string>(10).fill('guessed'),
      'expired',
    ]);
    const snapshot = waitFor<GameState>(host, 'game:state');
    expect(await send(host, 'room:sync')).toEqual({ ok: true });
    state = await snapshot;
    expect(state.round).toMatchObject({ number: 2, status: 'ready' });
    expect(roles().teamNo).not.toBe(first.teamNo);
    expect(await say(socket(dave!), code, 'between the rounds')).toEqual({ ok: true });

    // Round 2: one word, then the time runs out: the circle is full, the game ends.
    await startRound();
    await guess();
    const ended = waitFor<GameEnded>(host, 'game:ended');
    const lobby = stateWhere(host, (room: RoomState) => room.status === 'lobby');
    summary = await timeOut();
    expect(summary).toMatchObject({ number: 2, points: 1 });
    expect(await ended).toEqual({
      code,
      reason: 'score',
      winnerTeam: first.teamNo,
      teams: expect.arrayContaining([
        { teamNo: first.teamNo, score: 11 },
        { teamNo: first.teamNo === 1 ? 2 : 1, score: 1 },
      ]) as object,
    });
    await lobby;

    // Everyone heard the game's chat in the same order, wrong and right answers included.
    await sleep(150);
    const texts = heard.get(alice!.id)!.map((message) => message.text);
    for (const messages of heard.values()) {
      expect(messages.map((message) => message.text)).toEqual(texts);
    }
    expect(texts.slice(0, 2)).toEqual(['you sleep on it', 'pillow']);
    expect(texts).toContain('between the rounds');
    expect(heard.get(alice!.id)!.filter((message) => message.kind === 'answer')).toHaveLength(12);

    // The room plays again: its lobby chat starts afresh.
    const fresh = waitFor<ChatHistory>(host, 'chat:history');
    expect(await send(host, 'room:sync')).toEqual({ ok: true });
    expect((await fresh).messages).toEqual([]);
    expect(await say(socket(carol!), code, 'one more?')).toEqual({ ok: true });
    const again = waitFor<GameState>(host, 'game:state');
    expect(await send(host, 'game:start', { code })).toEqual({ ok: true });
    expect((await again).round).toMatchObject({ number: 1, status: 'ready' });
    // The second game's chat starts with it, not with the first game's.
    const second = waitFor<ChatHistory>(host, 'chat:history');
    expect(await send(host, 'room:sync')).toEqual({ ok: true });
    expect((await second).messages).toEqual([]);
  }, 30_000);
});
