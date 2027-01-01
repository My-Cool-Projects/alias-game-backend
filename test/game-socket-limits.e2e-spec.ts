import type { Redis } from 'ioredis';
import { io, type Socket } from 'socket.io-client';

import { PROTOCOL_VERSION, userSocketsKey } from './../src/game/game.constants.js';
import { REDIS_CLIENT } from './../src/redis/redis.module.js';
import { THROTTLE_KEY_PREFIX } from './../src/throttling/throttling.constants.js';
import { cleanUp } from './support/database.js';
import { startGameRoom, type GameRoomKit, type Player } from './support/game-room.js';
import { send, sleep } from './support/game-socket.js';

// The rate limits are off in the other suites (vitest.config.e2e.ts). Hoisted
// above the imports, so the configuration is validated with this value.
vi.hoisted(() => {
  vi.stubEnv('THROTTLE_ENABLED', 'true');
});

const MAX_SOCKETS = 10;
const MAX_EVENTS = 100;
const TOO_MANY = {
  ok: false,
  code: 'TOO_MANY_REQUESTS',
  details: { retryAfterMs: expect.any(Number) as number },
};

// How many sockets a user has open and how many events they send, counted
// over two instances that share PostgreSQL and Redis.
describe('Limits of the game socket (e2e)', () => {
  let kit: GameRoomKit;
  let redis: Redis;
  let alice: Player;
  let bob: Player;
  const sockets: Socket[] = [];

  /** 'connected', or the message and the data the handshake is refused with. */
  const connect = (player: Player, index = 0) => {
    const socket = io((index % 2 === 0 ? kit.first : kit.second).url, {
      transports: ['websocket'],
      reconnection: false,
      forceNew: true,
      auth: { token: player.token, protocolVersion: PROTOCOL_VERSION },
    });
    sockets.push(socket);
    return new Promise<unknown>((resolve) => {
      socket.once('connect', () => resolve('connected'));
      socket.once('connect_error', (error: Error & { data?: unknown }) =>
        resolve({ message: error.message, data: error.data }),
      );
    });
  };
  const REFUSED = { message: 'TOO_MANY_CONNECTIONS', data: { code: 'TOO_MANY_CONNECTIONS' } };

  const openOf = (player: Player) => redis.zcard(userSocketsKey(player.id));

  beforeAll(async () => {
    kit = await startGameRoom(['Cat']);
    redis = kit.first.app.get<Redis>(REDIS_CLIENT);
  });

  beforeEach(async () => {
    await cleanUp(kit.dataSource, 'TRUNCATE "users" CASCADE');
    // The sign-ins of the tests have a limit too.
    const counters = await redis.keys(`${THROTTLE_KEY_PREFIX}*`);
    if (counters.length > 0) await redis.del(...counters);
    alice = await kit.insertPlayer('Alice');
    bob = await kit.insertPlayer('Bob');
  });

  afterEach(() => {
    sockets.splice(0).forEach((socket) => socket.disconnect());
    kit.disconnectAll();
  });

  afterAll(() => kit.close());

  describe('open sockets', () => {
    it('lets 10 in of many at the same moment, on all instances together', async () => {
      const outcomes = await Promise.all(
        Array.from({ length: MAX_SOCKETS + 5 }, (_, index) => connect(alice, index)),
      );

      expect(outcomes.filter((outcome) => outcome === 'connected')).toHaveLength(MAX_SOCKETS);
      expect(outcomes.filter((outcome) => outcome !== 'connected')).toEqual(
        Array.from({ length: 5 }, () => REFUSED),
      );
      // Another user is not affected.
      expect(await connect(bob)).toBe('connected');
    });

    it('gives the place of a closed socket to the next one', async () => {
      await Promise.all(Array.from({ length: MAX_SOCKETS }, (_, index) => connect(alice, index)));
      expect(await connect(alice)).toEqual(REFUSED);

      sockets[3]!.disconnect();

      await expect.poll(() => openOf(alice)).toBe(MAX_SOCKETS - 1);
      expect(await connect(alice)).toBe('connected');
    });

    it('does not count the sockets of a crashed instance for ever', async () => {
      const past = Date.now() - 1_000;
      const stale = Array.from({ length: MAX_SOCKETS }, (_, index) => [past, `gone-${index}`]);
      await redis.zadd(userSocketsKey(alice.id), ...stale.flat());

      expect(await connect(alice)).toBe('connected');
      expect(await openOf(alice)).toBe(1);
    });

    it('renews the place at a heartbeat and frees it when the connection is cut', async () => {
      expect(await connect(alice)).toBe('connected');
      const { id } = sockets[0]!;
      const key = userSocketsKey(alice.id);
      // About to expire: only a heartbeat can save it.
      await redis.zadd(key, Date.now() + 500, id!);

      // The pong a client sends to a ping of the server.
      const engine = sockets[0]!.io.engine as unknown as { _sendPacket(type: string): void };
      engine._sendPacket('pong');

      await expect
        .poll(async () => Number(await redis.zscore(key, id!)) - Date.now())
        .toBeGreaterThan(30_000);

      sockets[0]!.io.engine.close();
      await expect.poll(() => openOf(alice)).toBe(0);
    });
  });

  describe('events', () => {
    it('refuses the 101st event of a user in the window, on any of their sockets', async () => {
      const [onFirst, onSecond] = [await kit.connect(alice), await kit.connect(alice, kit.second)];
      const answers = await Promise.all(
        Array.from({ length: MAX_EVENTS }, (_, index) =>
          send(index % 2 === 0 ? onFirst : onSecond, 'room:sync'),
        ),
      );
      // Alice is in no room, but her events were looked at.
      expect(answers).toEqual(
        Array.from({ length: MAX_EVENTS }, () => ({ ok: false, code: 'NOT_IN_ROOM' })),
      );

      const refused = (await send(onFirst, 'room:sync')) as typeof TOO_MANY;
      expect(refused).toEqual(TOO_MANY);
      expect(refused.details.retryAfterMs).toBeGreaterThan(0);
      expect(refused.details.retryAfterMs).toBeLessThanOrEqual(10_000);
      expect(await send(onSecond, 'room:sync')).toEqual(TOO_MANY);
      expect(onFirst.connected).toBe(true);

      // Another user is not affected.
      expect(await send(await kit.connect(bob), 'room:sync')).toMatchObject({
        code: 'NOT_IN_ROOM',
      });
    });

    it('counts unknown events and answers one without an acknowledgement', async () => {
      const socket = await kit.connect(alice);
      const exceptions: unknown[] = [];
      socket.on('exception', (refusal: unknown) => exceptions.push(refusal));

      for (let count = 0; count <= MAX_EVENTS; count++) socket.emit('no:such-event');

      await expect.poll(() => exceptions).toEqual([TOO_MANY]);
    });

    it('takes events again once the window has ended', async () => {
      const socket = await kit.connect(alice);
      await Promise.all(Array.from({ length: MAX_EVENTS }, () => send(socket, 'room:sync')));
      const refused = (await send(socket, 'room:sync')) as typeof TOO_MANY;
      expect(refused).toEqual(TOO_MANY);

      await sleep(refused.details.retryAfterMs + 50);

      expect(await send(socket, 'room:sync')).toEqual({ ok: false, code: 'NOT_IN_ROOM' });
    }, 20_000);
  });
});
