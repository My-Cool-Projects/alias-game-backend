import { randomUUID } from 'node:crypto';

import { io, type Socket } from 'socket.io-client';
import { DataSource } from 'typeorm';

import { PROTOCOL_VERSION } from './../src/game/game.constants.js';
import type { GameState, ScoreUpdated, WordAssigned } from './../src/game/game.types.js';
import { cleanUp } from './support/database.js';
import { startGameRoom, type GameRoomKit, type Player } from './support/game-room.js';
import { send, waitFor, type Instance } from './support/game-socket.js';

const WORDS = ['Cat', 'Dog', 'Owl', 'Fox', 'Bee', 'Ant', 'Cow', 'Pig', 'Rat', 'Bat'];

// One active session an account (game rules): signing in on another device
// during a game ends the old device's session and closes its sockets, on
// whichever instance they are. There is no pause of its own for a change of
// device: the absence rules apply (20 seconds for an explainer, the team
// pause below two connected players), and the new device plays on where the
// old one was. Two instances share PostgreSQL and Redis.
describe('Game, another device (e2e)', () => {
  let kit: GameRoomKit;
  let dataSource: DataSource;
  let players: Player[];

  interface Game {
    code: string;
    socketOf: Map<string, Socket>;
    state: GameState;
    /** The word on the explainer's screen. */
    word: string;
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

  /** A started game with its first round running, `perTeam` players a team. */
  const startRound = async (perTeam: 2 | 3): Promise<Game> => {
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
    const ready = waitFor<GameState>(host, 'game:state');
    expect(await send(host, 'game:start', { code })).toEqual({ ok: true });
    const { round } = await ready;

    const explainer = socketOf.get(round!.explainerId)!;
    const watcher = socketOf.get(opponentIdOf(await ready))!;
    const word = waitFor<WordAssigned>(explainer, 'word:assigned');
    const active = gameStateWhere(watcher, (state) => state.round?.status === 'active');
    expect(await send(explainer, 'round:start', { code })).toEqual({ ok: true });
    return { code, socketOf, state: await active, word: (await word).text };
  };

  const playerOf = (userId: string) => players.find((player) => player.id === userId)!;
  const explainerIdOf = (state: GameState) => state.round!.explainerId;
  const teamOf = (state: GameState, teamNo: number) =>
    state.players.filter((player) => player.teamNo === teamNo).map(({ userId }) => userId);
  const opponentIdOf = (state: GameState) => teamOf(state, state.round!.teamNo === 1 ? 2 : 1)[0]!;
  /** A player of the other team: they keep their device and watch. */
  const watcherOf = (game: Game) => game.socketOf.get(opponentIdOf(game.state))!;
  const guesserIdOf = (state: GameState) =>
    teamOf(state, state.round!.teamNo).find((userId) => userId !== explainerIdOf(state))!;

  /** The instance the player's socket is not on: the new device lands on the other one. */
  const otherInstance = (game: Game, userId: string): Instance => {
    const index = players.findIndex((player) => player.id === userId);
    // kit.lobby puts every other player on the second instance.
    return index % 2 === 0 ? kit.second : kit.first;
  };

  /**
   * The player signs in on another device: their old socket is told and
   * closed. Gives the new sign-in, not yet connected.
   */
  const signInElsewhere = async (game: Game, userId: string) => {
    const old = game.socketOf.get(userId)!;
    const told = waitFor<{ code: string }>(old, 'session:revoked');
    const closed = waitFor<string>(old, 'disconnect');
    const player = await kit.signIn(playerOf(userId));
    expect(await told).toEqual({ code: 'SESSION_REPLACED' });
    await closed;
    game.socketOf.delete(userId);
    return player;
  };

  /** The new device connects, on the other instance. */
  const connectNew = async (game: Game, player: Player) => {
    const socket = await kit.connect(player, otherInstance(game, player.id));
    game.socketOf.set(player.id, socket);
    return socket;
  };

  /** The guesser names the word on the screen; the explainer gets the next. */
  const guess = async (game: Game, guesser: Socket, explainer: Socket) => {
    const next = waitFor<WordAssigned>(explainer, 'word:assigned');
    const scored = waitFor<ScoreUpdated>(watcherOf(game), 'score:updated');
    expect(
      await send(guesser, 'chat:message', {
        code: game.code,
        clientId: randomUUID(),
        text: game.word,
      }),
    ).toEqual({ ok: true });
    game.word = (await next).text;
    return await scored;
  };

  const scoreOf = (state: { teams: { teamNo: number; score: number }[] }, teamNo: number) =>
    state.teams.find((team) => team.teamNo === teamNo)!.score;

  beforeAll(async () => {
    kit = await startGameRoom(WORDS);
    dataSource = kit.dataSource;
  });

  beforeEach(async () => {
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

  it('lets the explainer of a team of three go on from another device: same word, deadline and score', async () => {
    const game = await startRound(3);
    const { teamNo, number, endsAt } = game.state.round!;
    const explainerId = explainerIdOf(game.state);
    const guesser = game.socketOf.get(guesserIdOf(game.state))!;
    await guess(game, guesser, game.socketOf.get(explainerId)!);
    const watcher = watcherOf(game);

    const away = gameStateWhere(watcher, (state) => state.round?.explainerAwayUntil !== null);
    const player = await signInElsewhere(game, explainerId);
    // The absence rules: 20 seconds, the round goes on meanwhile.
    expect((await away).round).toMatchObject({ status: 'active', number, endsAt });

    const back = gameStateWhere(watcher, (state) => state.round?.explainerAwayUntil === null);
    const socket = await connectNew(game, player);
    const state = await back;
    expect(state.status).toBe('active');
    // The deadline does not move with a change of device.
    expect(state.round).toMatchObject({ status: 'active', number, teamNo, endsAt });
    expect(scoreOf(state, teamNo)).toBe(1);

    // The new device sees the word on the screen, and explains on.
    const word = waitFor<WordAssigned>(socket, 'word:assigned');
    expect(await send(socket, 'room:sync')).toEqual({ ok: true });
    expect(await word).toEqual({ code: game.code, number, wordNumber: 2, text: game.word });
    expect(scoreOf(await guess(game, guesser, socket), teamNo)).toBe(2);
  });

  it('pauses a team of two while its explainer changes device, then runs on with the time left', async () => {
    const game = await startRound(2);
    const { teamNo, number } = game.state.round!;
    const explainerId = explainerIdOf(game.state);
    const watcher = watcherOf(game);

    const paused = gameStateWhere(watcher, (state) => state.status === 'paused');
    const player = await signInElsewhere(game, explainerId);
    const { round: frozen } = await paused;
    expect(frozen).toMatchObject({ status: 'paused', number });

    const running = gameStateWhere(watcher, (state) => state.status === 'active');
    // Connecting is enough: the word comes again when the game runs on.
    const socket = io(otherInstance(game, explainerId).url, {
      transports: ['websocket'],
      reconnection: false,
      forceNew: true,
      autoConnect: false,
      auth: { token: player.token, protocolVersion: PROTOCOL_VERSION },
    });
    const word = waitFor<WordAssigned>(socket, 'word:assigned');
    socket.connect();
    game.socketOf.set(explainerId, socket);

    const state = await running;
    expect(state.round).toMatchObject({ status: 'active', number, teamNo });
    const left = new Date(state.round!.endsAt!).getTime() - new Date(state.serverTime).getTime();
    expect(left).toBeLessThanOrEqual(frozen!.remainingMs!);
    expect(left).toBeGreaterThan(frozen!.remainingMs! - 5_000);
    expect(await word).toEqual({ code: game.code, number, wordNumber: 1, text: game.word });
    socket.disconnect();
  });

  it('lets a guesser answer from the new device', async () => {
    const game = await startRound(3);
    const { teamNo } = game.state.round!;
    const explainer = game.socketOf.get(explainerIdOf(game.state))!;
    const guesserId = guesserIdOf(game.state);

    const player = await signInElsewhere(game, guesserId);
    const socket = await connectNew(game, player);

    expect(scoreOf(await guess(game, socket, explainer), teamNo)).toBe(1);
  });

  it('keeps the old device out: its token opens no socket any more', async () => {
    const game = await startRound(3);
    const explainerId = explainerIdOf(game.state);
    const { token: oldToken } = playerOf(explainerId);
    await signInElsewhere(game, explainerId);

    const socket = io(kit.first.url, {
      transports: ['websocket'],
      reconnection: false,
      forceNew: true,
      auth: { token: oldToken, protocolVersion: PROTOCOL_VERSION },
    });
    const error = await waitFor<Error & { data?: unknown }>(socket, 'connect_error');
    socket.disconnect();

    expect(error.data).toEqual({ code: 'UNAUTHORIZED' });
  });
});
