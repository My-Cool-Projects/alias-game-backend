import { PasswordHasher } from '@nestjs/authentication';
import { getDataSourceToken } from '@nestjs/typeorm';

import { io, Socket } from 'socket.io-client';
import request from 'supertest';
import { DataSource } from 'typeorm';

import { PROTOCOL_VERSION } from './../src/game/game.constants.js';
import type { RoomPresence, RoomState } from './../src/game/game.types.js';
import { cleanUp } from './support/database.js';
import {
  eventually,
  send,
  startApp,
  stateWhere,
  waitFor,
  type Instance,
} from './support/game-socket.js';

const PASSWORD = 'correct horse battery';

interface Player {
  id: string;
  email: string;
  token: string;
}

// Sprint 3 is done when four test clients gather in a room 2 on 2, see the
// same state, the host manages the room, and a sign-in on another device
// resets the sockets (backend sprint plan). One story, on two instances that
// share PostgreSQL and Redis; both come from Testcontainers.
describe('Game lobby, 2 on 2 (e2e)', () => {
  const hasher = new PasswordHasher({ logN: 10 });
  let first: Instance;
  let second: Instance;
  let dataSource: DataSource;
  const sockets: Socket[] = [];
  /** The newest room:state each socket got, recorded from its connection on. */
  const newest = new Map<Socket, RoomState>();

  const login = async (email: string) => {
    const { body } = await request(first.app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email, password: PASSWORD })
      .expect(200);
    return (body as { accessToken: string }).accessToken;
  };

  const insertPlayer = async (nickname: string): Promise<Player> => {
    const email = `${nickname.toLowerCase()}@example.com`;
    const [{ id }] = (await dataSource.query(
      `INSERT INTO "users" ("email", "nickname", "nicknameNorm", "role", "dataConsentAt",
         "passwordHash", "activatedAt")
       VALUES ($1, $2::varchar, lower($2::varchar), 'player', now(), $3, now()) RETURNING "id"`,
      [email, nickname, await hasher.hash(PASSWORD)],
    )) as [{ id: string }];
    return { id, email, token: await login(email) };
  };

  const connect = async (token: string, instance: Instance) => {
    const socket = io(instance.url, {
      transports: ['websocket'],
      reconnection: false,
      forceNew: true,
      auth: { token, protocolVersion: PROTOCOL_VERSION, clientVersion: 'e2e' },
    });
    sockets.push(socket);
    socket.on('room:state', (state: RoomState) => {
      if (state.version > (newest.get(socket)?.version ?? -1)) newest.set(socket, state);
    });
    await waitFor(socket, 'connect');
    return socket;
  };

  /** The snapshot of the version: every socket got it as its newest, and they are equal. */
  const everyoneSees = async (all: Socket[], version: number) => {
    const states = await eventually(
      async () => all.map((socket) => newest.get(socket)),
      (found) => found.every((state) => state !== undefined && state.version >= version),
    );
    for (const state of states) expect(state).toEqual(states[0]);
    expect(states[0]?.version).toBe(version);
    return states[0]!;
  };

  const presenceOf = (socket: Socket, userId: string, online: boolean) =>
    new Promise<void>((resolve) => {
      const listener = (event: RoomPresence) => {
        if (event.userId !== userId || event.online !== online) return;
        socket.off('room:presence', listener);
        resolve();
      };
      socket.on('room:presence', listener);
    });

  beforeAll(async () => {
    first = await startApp(hasher);
    second = await startApp(hasher);
    dataSource = first.app.get<DataSource>(getDataSourceToken());
  });

  beforeEach(async () => {
    await cleanUp(
      dataSource,
      'TRUNCATE "words", "theme_translations", "themes" RESTART IDENTITY CASCADE',
    );
    await cleanUp(dataSource, 'TRUNCATE "users" CASCADE');
  });

  afterEach(() => {
    sockets.splice(0).forEach((socket) => socket.disconnect());
    newest.clear();
  });

  afterAll(async () => {
    await first.app.close();
    await second.app.close();
  });

  it('four players gather 2 on 2, the host manages the room, a new sign-in resets a socket', async () => {
    const [{ id: themeId }] = (await dataSource.query(
      `INSERT INTO "themes" ("code") VALUES ('animals') RETURNING "id"`,
    )) as [{ id: number }];
    await dataSource.query(
      `INSERT INTO "words" ("themeId", "language", "text", "textNorm") VALUES ($1, 'en', 'cat', 'cat')`,
      [themeId],
    );
    const alice = await insertPlayer('Alice');
    const bob = await insertPlayer('Bob');
    const carol = await insertPlayer('Carol');
    const dave = await insertPlayer('Dave');

    // The host creates the room over REST; everyone else joins over the socket.
    const { body } = await request(first.app.getHttpServer())
      .post('/api/v1/rooms')
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ language: 'en', themeId, roundSeconds: 60 })
      .expect(201);
    const { code } = body as { code: string };
    const aliceSocket = await connect(alice.token, first);
    let bobSocket = await connect(bob.token, second);
    const carolSocket = await connect(carol.token, first);
    const daveSocket = await connect(dave.token, second);
    for (const socket of [bobSocket, carolSocket, daveSocket]) {
      expect(await send(socket, 'room:join', { code })).toEqual({ ok: true });
    }

    // Teams 2 on 2: three joins, then four team picks.
    expect(await send(aliceSocket, 'team:join', { code, teamNo: 1 })).toEqual({ ok: true });
    expect(await send(bobSocket, 'team:join', { code, teamNo: 1 })).toEqual({ ok: true });
    expect(await send(carolSocket, 'team:join', { code, teamNo: 2 })).toEqual({ ok: true });
    expect(await send(daveSocket, 'team:join', { code, teamNo: 2 })).toEqual({ ok: true });
    let all = [aliceSocket, bobSocket, carolSocket, daveSocket];
    const gathered = await everyoneSees(all, 7);
    expect(gathered).toMatchObject({ code, hostId: alice.id, status: 'lobby' });
    expect(gathered.players).toEqual([
      expect.objectContaining({ userId: alice.id, teamNo: 1, online: true }),
      expect.objectContaining({ userId: bob.id, teamNo: 1, online: true }),
      expect.objectContaining({ userId: carol.id, teamNo: 2, online: true }),
      expect.objectContaining({ userId: dave.id, teamNo: 2, online: true }),
    ]);

    // The host changes the settings; another player may not.
    expect(await send(aliceSocket, 'room:settings', { code, targetScore: 50 })).toEqual({
      ok: true,
    });
    expect((await everyoneSees(all, 8)).targetScore).toBe(50);
    expect(await send(bobSocket, 'room:settings', { code, targetScore: 20 })).toEqual({
      ok: false,
      code: 'NOT_HOST',
    });

    // The host removes Dave, who comes back and picks his team again.
    const kicked = waitFor(daveSocket, 'room:kicked');
    expect(await send(aliceSocket, 'room:kick', { code, userId: dave.id })).toEqual({ ok: true });
    expect(await kicked).toEqual({ code });
    expect((await everyoneSees([aliceSocket, bobSocket, carolSocket], 9)).players).toHaveLength(3);
    expect(await send(daveSocket, 'room:join', { code })).toEqual({ ok: true });
    expect(await send(daveSocket, 'team:join', { code, teamNo: 2 })).toEqual({ ok: true });
    expect((await everyoneSees(all, 11)).players).toHaveLength(4);

    // Bob signs in on another device: his old socket is told and closed, the
    // room sees him go and come back, and he is still in his team.
    const revoked = waitFor<{ code: string }>(bobSocket, 'session:revoked');
    const closed = waitFor<string>(bobSocket, 'disconnect');
    const offline = presenceOf(aliceSocket, bob.id, false);
    const newToken = await login(bob.email);
    expect(await revoked).toEqual({ code: 'SESSION_REPLACED' });
    expect(await closed).toBe('io server disconnect');
    await offline;

    const online = presenceOf(carolSocket, bob.id, true);
    bobSocket = await connect(newToken, first);
    await online;
    const synced = stateWhere(bobSocket, () => true);
    expect(await send(bobSocket, 'room:sync')).toEqual({ ok: true });
    const state = await synced;
    expect(state.version).toBe(11);
    expect(state.players).toContainEqual(
      expect.objectContaining({ userId: bob.id, teamNo: 1, online: true }),
    );

    // Everyone is still in the room channel: the next change reaches all four.
    all = [aliceSocket, bobSocket, carolSocket, daveSocket];
    expect(await send(aliceSocket, 'room:settings', { code, roundSeconds: 90 })).toEqual({
      ok: true,
    });
    expect((await everyoneSees(all, 12)).roundSeconds).toBe(90);
  });
});
