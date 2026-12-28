import { AddressInfo } from 'node:net';

import { PasswordHasher } from '@nestjs/authentication';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { getDataSourceToken } from '@nestjs/typeorm';

import { io, Socket } from 'socket.io-client';
import request from 'supertest';
import { DataSource } from 'typeorm';

import { AppModule } from './../src/app.module.js';
import { configureApp, configureWebSockets } from './../src/app.setup.js';
import { GAME_NAMESPACE, PROTOCOL_VERSION } from './../src/game/game.constants.js';
import type { RoomPresence, RoomState } from './../src/game/game.types.js';
import { LobbyGateway } from './../src/game/lobby.gateway.js';
import { cleanUp } from './support/database.js';

const PASSWORD = 'correct horse battery';

interface Instance {
  app: INestApplication;
  url: string;
}

interface Player {
  id: string;
  token: string;
}

async function startApp(hasher: PasswordHasher): Promise<Instance> {
  const moduleFixture = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(PasswordHasher)
    .useValue(hasher)
    .compile();
  const app = moduleFixture.createNestApplication();
  configureApp(app);
  await configureWebSockets(app);
  await app.listen(0, '127.0.0.1');
  const { port } = app.getHttpServer().address() as AddressInfo;
  return { app, url: `http://127.0.0.1:${port}${GAME_NAMESPACE}` };
}

function waitFor<T = unknown>(socket: Socket, event: string): Promise<T> {
  return new Promise((resolve) => socket.once(event, resolve));
}

/** The next room:state that satisfies the check; earlier ones are skipped. */
function stateWhere(socket: Socket, check: (state: RoomState) => boolean): Promise<RoomState> {
  return new Promise((resolve) => {
    const listener = (state: RoomState) => {
      if (!check(state)) return;
      socket.off('room:state', listener);
      resolve(state);
    };
    socket.on('room:state', listener);
  });
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Polls until the value satisfies the check: the server finishes a connection after the client sees it. */
async function eventually<T>(read: () => Promise<T>, check: (value: T) => boolean): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const value = await read();
    if (check(value) || attempt === 50) return value;
    await sleep(20);
  }
}

// Lobby events of the game socket: joining and leaving a room, picking a
// team, snapshots with their version, presence, and the acknowledgements.
// Two instances share one Redis, as behind a load balancer; PostgreSQL and
// Redis come from Testcontainers.
describe('Game lobby (e2e)', () => {
  const hasher = new PasswordHasher({ logN: 10 });
  let passwordHash: string;
  let first: Instance;
  let second: Instance;
  let dataSource: DataSource;
  let themeId: number;
  let alice: Player;
  let bob: Player;
  let carol: Player;
  const sockets: Socket[] = [];

  const insertPlayer = async (nickname: string): Promise<Player> => {
    const email = `${nickname.toLowerCase()}@example.com`;
    const [{ id }] = (await dataSource.query(
      `INSERT INTO "users" ("email", "nickname", "nicknameNorm", "role", "dataConsentAt",
         "passwordHash", "activatedAt")
       VALUES ($1, $2::varchar, lower($2::varchar), 'player', now(), $3, now()) RETURNING "id"`,
      [email, nickname, passwordHash],
    )) as [{ id: string }];
    const { body } = await request(first.app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email, password: PASSWORD })
      .expect(200);
    return { id, token: (body as { accessToken: string }).accessToken };
  };

  const rest = (player: Player, method: 'post' | 'get', path: string) =>
    request(first.app.getHttpServer())
      [method](`/api/v1${path}`)
      .set('Authorization', `Bearer ${player.token}`);

  /** A room the player created over REST, its code. */
  const createRoom = async (player: Player) =>
    (
      (
        await rest(player, 'post', '/rooms')
          .send({ language: 'en', themeId, roundSeconds: 60 })
          .expect(201)
      ).body as { code: string }
    ).code;

  /** A connected socket of the player. */
  const connect = async (player: Player, instance = first) => {
    const socket = io(instance.url, {
      transports: ['websocket'],
      reconnection: false,
      forceNew: true,
      auth: { token: player.token, protocolVersion: PROTOCOL_VERSION },
    });
    sockets.push(socket);
    await waitFor(socket, 'connect');
    return socket;
  };

  /** Sends the event and gives its acknowledgement. */
  const send = (socket: Socket, event: string, data?: unknown) =>
    new Promise<unknown>((resolve) => {
      if (data === undefined) socket.emit(event, resolve);
      else socket.emit(event, data, resolve);
    });

  /** The user ids of the sockets in the room's channel, on every instance. */
  const channelMembers = async (code: string) => {
    const found = await first.app.get(LobbyGateway).server.in(`room:${code}`).fetchSockets();
    return found.map((socket) => (socket.data as { session: { userId: string } }).session.userId);
  };

  beforeAll(async () => {
    first = await startApp(hasher);
    second = await startApp(hasher);
    dataSource = first.app.get<DataSource>(getDataSourceToken());
    passwordHash = await hasher.hash(PASSWORD);
    await dataSource.query(
      'TRUNCATE "words", "theme_translations", "themes" RESTART IDENTITY CASCADE',
    );
    [{ id: themeId }] = (await dataSource.query(
      `INSERT INTO "themes" ("code") VALUES ('animals') RETURNING "id"`,
    )) as [{ id: number }];
    await dataSource.query(
      `INSERT INTO "words" ("themeId", "language", "text", "textNorm") VALUES ($1, 'en', 'cat', 'cat')`,
      [themeId],
    );
  });

  beforeEach(async () => {
    await cleanUp(dataSource, 'TRUNCATE "users" CASCADE');
    alice = await insertPlayer('Alice');
    bob = await insertPlayer('Bob');
    carol = await insertPlayer('Carol');
  });

  afterEach(() => {
    sockets.splice(0).forEach((socket) => socket.disconnect());
  });

  afterAll(async () => {
    await first.app.close();
    await second.app.close();
  });

  describe('room:join', () => {
    it('adds the player; every player of the room, on any instance, gets the snapshot', async () => {
      const code = await createRoom(alice);
      const aliceSocket = await connect(alice);
      const bobSocket = await connect(bob, second);
      const aliceSees = waitFor<RoomState>(aliceSocket, 'room:state');
      const bobSees = waitFor<RoomState>(bobSocket, 'room:state');

      expect(await send(bobSocket, 'room:join', { code: code.toLowerCase() })).toEqual({
        ok: true,
      });

      const state = await aliceSees;
      expect(state).toMatchObject({
        code,
        hostId: alice.id,
        status: 'lobby',
        version: 1,
        players: [
          { userId: alice.id, nickname: 'Alice', teamNo: null, online: true },
          { userId: bob.id, nickname: 'Bob', teamNo: null, online: true },
        ],
      });
      expect(await bobSees).toEqual(state);
    });

    it('answers ROOM_NOT_FOUND for an unknown room', async () => {
      const socket = await connect(bob);

      expect(await send(socket, 'room:join', { code: 'K7P2QX9M' })).toEqual({
        ok: false,
        code: 'ROOM_NOT_FOUND',
      });
    });

    it('answers ALREADY_IN_ROOM to a player of another room', async () => {
      const code = await createRoom(alice);
      await createRoom(bob);
      const socket = await connect(bob);

      expect(await send(socket, 'room:join', { code })).toEqual({
        ok: false,
        code: 'ALREADY_IN_ROOM',
      });
    });

    it.each([
      [
        'no payload',
        undefined,
        [
          { field: 'code', code: 'INVALID_ROOM_CODE' },
          { field: 'code', code: 'MUST_BE_STRING' },
        ],
      ],
      ['a bad code', { code: 'K7P2QX9O' }, [{ field: 'code', code: 'INVALID_ROOM_CODE' }]],
      [
        'an unknown field',
        { code: 'K7P2QX9M', role: 'host' },
        [{ field: 'role', code: 'PROPERTY_NOT_ALLOWED' }],
      ],
    ])('answers VALIDATION_FAILED to %s', async (_, data, details) => {
      const socket = await connect(bob);

      expect(await send(socket, 'room:join', data)).toEqual({
        ok: false,
        code: 'VALIDATION_FAILED',
        details,
      });
    });

    it('sends the refusal as an exception event when the client wants no acknowledgement', async () => {
      const socket = await connect(bob);
      const exception = waitFor(socket, 'exception');

      socket.emit('room:join', { code: 'K7P2QX9M' });

      expect(await exception).toEqual({ ok: false, code: 'ROOM_NOT_FOUND' });
    });
  });

  describe('REST changes', () => {
    it('reach the sockets: a player who joins over REST gets the snapshot on their socket', async () => {
      const code = await createRoom(alice);
      const aliceSocket = await connect(alice, second);
      const carolSocket = await connect(carol);
      const aliceSees = waitFor<RoomState>(aliceSocket, 'room:state');
      const carolSees = waitFor<RoomState>(carolSocket, 'room:state');

      await rest(carol, 'post', `/rooms/${code}/join`).expect(200);

      expect((await aliceSees).players.map((player) => player.userId)).toEqual([
        alice.id,
        carol.id,
      ]);
      expect((await carolSees).version).toBe(1);
    });
  });

  describe('team:join', () => {
    it('puts the player in the team; the room gets the snapshot', async () => {
      const code = await createRoom(alice);
      const aliceSocket = await connect(alice);
      const bobSocket = await connect(bob, second);
      await send(bobSocket, 'room:join', { code });
      const aliceSees = stateWhere(aliceSocket, (state) => state.version === 2);

      expect(await send(bobSocket, 'team:join', { code, teamNo: 2 })).toEqual({ ok: true });

      expect((await aliceSees).players).toMatchObject([
        { userId: alice.id, teamNo: null },
        { userId: bob.id, teamNo: 2 },
      ]);
    });

    it('answers TEAM_FULL to a seventh player of a team', async () => {
      const code = await createRoom(alice);
      await dataSource.query(
        `INSERT INTO "users" ("email", "nickname", "nicknameNorm", "dataConsentAt")
         SELECT 'team' || n || '@example.com', 'Team_' || n, 'team_' || n, now()
         FROM generate_series(1, 6) AS n`,
      );
      await dataSource.query(
        `INSERT INTO "room_players" ("roomId", "userId", "teamNo")
         SELECT r."id", u."id", 1 FROM "rooms" r, "users" u
         WHERE r."code" = $1 AND u."nickname" LIKE 'Team\\_%'`,
        [code],
      );
      const socket = await connect(alice);

      expect(await send(socket, 'team:join', { code, teamNo: 1 })).toEqual({
        ok: false,
        code: 'TEAM_FULL',
      });
    });

    it('answers ROOM_IN_GAME while a game is running', async () => {
      const code = await createRoom(alice);
      await dataSource.query(`UPDATE "rooms" SET "status" = 'playing' WHERE "code" = $1`, [code]);
      const socket = await connect(alice);

      expect(await send(socket, 'team:join', { code, teamNo: 1 })).toEqual({
        ok: false,
        code: 'ROOM_IN_GAME',
      });
    });

    it('answers NOT_IN_ROOM to a user who is not a player of the room', async () => {
      const code = await createRoom(alice);
      const socket = await connect(bob);

      expect(await send(socket, 'team:join', { code, teamNo: 1 })).toEqual({
        ok: false,
        code: 'NOT_IN_ROOM',
      });
    });

    it.each([3, 0, '1', null])('answers VALIDATION_FAILED to team %j', async (teamNo) => {
      const code = await createRoom(alice);
      const socket = await connect(alice);

      expect(await send(socket, 'team:join', { code, teamNo })).toEqual({
        ok: false,
        code: 'VALIDATION_FAILED',
        details: [{ field: 'teamNo', code: 'INVALID_TEAM_NO' }],
      });
    });
  });

  describe('room:leave', () => {
    it('takes the player out of the room and its channel; the others get the snapshot', async () => {
      const code = await createRoom(alice);
      await rest(bob, 'post', `/rooms/${code}/join`).expect(200);
      const aliceSocket = await connect(alice, second);
      const bobSocket = await connect(bob);
      const bobSees = stateWhere(bobSocket, (state) => state.version === 2);

      expect(await send(aliceSocket, 'room:leave', { code })).toEqual({ ok: true });

      expect(await bobSees).toMatchObject({ hostId: bob.id, players: [{ userId: bob.id }] });
      expect(
        await eventually(
          () => channelMembers(code),
          (members) => members.length === 1,
        ),
      ).toEqual([bob.id]);
    });

    it('closes the room when its last player leaves: nobody is left in its channel', async () => {
      const code = await createRoom(alice);
      const socket = await connect(alice);
      await eventually(
        () => channelMembers(code),
        (members) => members.length === 1,
      );

      expect(await send(socket, 'room:leave', { code })).toEqual({ ok: true });

      expect(
        await eventually(
          () => channelMembers(code),
          (members) => members.length === 0,
        ),
      ).toEqual([]);
      await rest(alice, 'get', `/rooms/${code}`).expect(404);
    });

    it('answers NOT_IN_ROOM to a user who is not a player of the room', async () => {
      const code = await createRoom(alice);
      const socket = await connect(bob);

      expect(await send(socket, 'room:leave', { code })).toEqual({
        ok: false,
        code: 'NOT_IN_ROOM',
      });
    });
  });

  describe('room:sync', () => {
    it('sends the socket the snapshot, with who is online', async () => {
      const code = await createRoom(alice);
      await rest(bob, 'post', `/rooms/${code}/join`).expect(200);
      const socket = await connect(alice, second);
      const state = waitFor<RoomState>(socket, 'room:state');

      expect(await send(socket, 'room:sync')).toEqual({ ok: true });

      expect(await state).toMatchObject({
        code,
        version: 1,
        players: [
          { userId: alice.id, online: true },
          { userId: bob.id, online: false },
        ],
      });
    });

    it('answers NOT_IN_ROOM to a user in no room', async () => {
      const socket = await connect(alice);

      expect(await send(socket, 'room:sync')).toEqual({ ok: false, code: 'NOT_IN_ROOM' });
    });
  });

  describe('presence', () => {
    it("puts a player's socket in the channel of their room when it connects", async () => {
      const code = await createRoom(alice);

      await connect(alice, second);

      expect(
        await eventually(
          () => channelMembers(code),
          (members) => members.length === 1,
        ),
      ).toEqual([alice.id]);
    });

    it('tells the room when a player comes online and when their last socket goes', async () => {
      const code = await createRoom(alice);
      await rest(bob, 'post', `/rooms/${code}/join`).expect(200);
      const aliceSocket = await connect(alice);
      const online = waitFor<RoomPresence>(aliceSocket, 'room:presence');

      const bobTab = await connect(bob, second);
      expect(await online).toEqual({ userId: bob.id, online: true });
      const bobOtherTab = await connect(bob);
      await waitFor(aliceSocket, 'room:presence');

      const presence: RoomPresence[] = [];
      aliceSocket.on('room:presence', (event: RoomPresence) => presence.push(event));
      bobTab.disconnect();
      await sleep(300);
      // Bob still has a socket.
      expect(presence).toEqual([]);

      const offline = waitFor<RoomPresence>(aliceSocket, 'room:presence');
      bobOtherTab.disconnect();
      expect(await offline).toEqual({ userId: bob.id, online: false });
    });
  });

  describe('host rights', () => {
    /** A room of Alice (host) and Bob, both connected on different instances. */
    const lobby = async () => {
      const code = await createRoom(alice);
      await rest(bob, 'post', `/rooms/${code}/join`).expect(200);
      const aliceSocket = await connect(alice);
      const bobSocket = await connect(bob, second);
      return { code, aliceSocket, bobSocket };
    };

    it('room:settings changes the settings; the room gets the snapshot', async () => {
      const { code, aliceSocket, bobSocket } = await lobby();
      const bobSees = stateWhere(bobSocket, (state) => state.version === 2);

      expect(
        await send(aliceSocket, 'room:settings', { code, roundSeconds: 30, targetScore: 40 }),
      ).toEqual({ ok: true });

      expect(await bobSees).toMatchObject({ roundSeconds: 30, targetScore: 40, language: 'en' });
    });

    it.each([
      ['a null field', { targetScore: null }, [{ field: 'targetScore', code: 'MUST_BE_INTEGER' }]],
      [
        'a round of 45 seconds',
        { roundSeconds: 45 },
        [{ field: 'roundSeconds', code: 'INVALID_ROUND_SECONDS' }],
      ],
      ['no setting', {}, [{ field: '', code: 'NOTHING_TO_UPDATE' }]],
    ])('room:settings answers VALIDATION_FAILED to %s', async (_, settings, details) => {
      const code = await createRoom(alice);
      const socket = await connect(alice);

      expect(await send(socket, 'room:settings', { code, ...settings })).toMatchObject({
        ok: false,
        code: 'VALIDATION_FAILED',
        details: expect.arrayContaining(details),
      });
    });

    it('room:settings answers NOT_HOST to a player who is not the host', async () => {
      const { code, bobSocket } = await lobby();

      expect(await send(bobSocket, 'room:settings', { code, targetScore: 40 })).toEqual({
        ok: false,
        code: 'NOT_HOST',
      });
    });

    it('room:kick removes the player, who hears room:kicked; the others get the snapshot', async () => {
      const { code, aliceSocket, bobSocket } = await lobby();
      const kicked = waitFor(bobSocket, 'room:kicked');
      const aliceSees = stateWhere(aliceSocket, (state) => state.version === 2);

      expect(await send(aliceSocket, 'room:kick', { code, userId: bob.id })).toEqual({ ok: true });

      expect(await kicked).toEqual({ code });
      expect((await aliceSees).players.map((player) => player.userId)).toEqual([alice.id]);
      expect(
        await eventually(
          () => channelMembers(code),
          (members) => members.length === 1,
        ),
      ).toEqual([alice.id]);
      // Kicked, not banned.
      expect(await send(bobSocket, 'room:join', { code })).toEqual({ ok: true });
    });

    it('room:kick answers CANNOT_KICK_SELF to the host naming themselves', async () => {
      const { code, aliceSocket } = await lobby();

      expect(await send(aliceSocket, 'room:kick', { code, userId: alice.id })).toEqual({
        ok: false,
        code: 'CANNOT_KICK_SELF',
      });
    });

    it('room:host hands the host rights over; the room gets the snapshot', async () => {
      const { code, aliceSocket, bobSocket } = await lobby();
      const bobSees = stateWhere(bobSocket, (state) => state.version === 2);

      expect(await send(aliceSocket, 'room:host', { code, userId: bob.id })).toEqual({ ok: true });

      expect((await bobSees).hostId).toBe(bob.id);
      expect(await send(aliceSocket, 'room:kick', { code, userId: bob.id })).toEqual({
        ok: false,
        code: 'NOT_HOST',
      });
    });

    it.each(['room:kick', 'room:host'])(
      '%s answers PLAYER_NOT_FOUND for a user not in the room',
      async (event) => {
        const { code, aliceSocket } = await lobby();

        expect(await send(aliceSocket, event, { code, userId: carol.id })).toEqual({
          ok: false,
          code: 'PLAYER_NOT_FOUND',
        });
      },
    );

    it.each(['room:kick', 'room:host'])(
      '%s answers VALIDATION_FAILED to a bad user id',
      async (event) => {
        const { code, aliceSocket } = await lobby();

        expect(await send(aliceSocket, event, { code, userId: 'bob' })).toEqual({
          ok: false,
          code: 'VALIDATION_FAILED',
          details: [{ field: 'userId', code: 'INVALID_USER_ID' }],
        });
      },
    );
  });
});
