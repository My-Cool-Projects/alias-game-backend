import { PasswordHasher } from '@nestjs/authentication';
import { getDataSourceToken } from '@nestjs/typeorm';

import type { Job, Queue } from 'bullmq';
import { io, Socket } from 'socket.io-client';
import request from 'supertest';
import { DataSource } from 'typeorm';

import { PROTOCOL_VERSION } from '../../src/game/game.constants.js';
import { cleanUp } from './database.js';
import { send, sleep, startApp, waitFor, type Instance } from './game-socket.js';

/** How long close() waits for the work of the sockets it disconnects. */
const CLOSE_SETTLE_MS = 300;
/** How long close() waits, at most, for the statistics of the finished games to be recorded. */
const STATS_SETTLE_MS = 5_000;

const PASSWORD = 'correct horse battery';

/**
 * The newest timer job of a round or game (`round-end`, `explainer-away` or
 * `game-pause`): its id carries its deadline, which a test may have moved.
 */
export async function timerJob(
  queue: Queue,
  name: string,
  ownerId: string,
): Promise<Job | undefined> {
  const prefix = `${name}-${ownerId}-`;
  const jobs = await queue.getJobs(['delayed', 'waiting', 'active', 'completed', 'failed']);
  return jobs
    .filter((job) => job.id?.startsWith(prefix))
    .sort((a, b) => b.timestamp - a.timestamp)[0];
}

/** A signed-in, activated player. */
export interface Player {
  id: string;
  email: string;
  token: string;
}

export type TeamChoice = 1 | 2 | null;

/**
 * Two app instances sharing PostgreSQL and Redis, as behind a load balancer,
 * with a theme of the given English words, and helpers to bring players
 * into a room's lobby over REST and the game socket.
 */
export interface GameRoomKit {
  first: Instance;
  second: Instance;
  dataSource: DataSource;
  themeId: number;
  insertPlayer(nickname: string): Promise<Player>;
  /** The player signs in again, as on another device: the session of `player.token` ends. */
  signIn(player: Player): Promise<Player>;
  /** A POST to the REST API as the player. */
  rest(player: Player, path: string): request.Test;
  /** A connected game socket of the player, on any instance (one in a process of its own too). */
  connect(player: Player, instance?: Pick<Instance, 'url'>): Promise<Socket>;
  /**
   * A room of the first player, with the players in the teams given (null:
   * no team), and a socket of each, every other one on the second instance.
   */
  lobby(
    teams: [Player, TeamChoice][],
    settings?: { targetScore?: number },
  ): Promise<{ code: string; socketOf: Map<string, Socket> }>;
  /** Disconnects every socket opened so far: after each test. */
  disconnectAll(): void;
  close(): Promise<void>;
}

export async function startGameRoom(words: string[]): Promise<GameRoomKit> {
  const hasher = new PasswordHasher({ logN: 10 });
  const first = await startApp(hasher);
  const second = await startApp(hasher);
  const dataSource = first.app.get<DataSource>(getDataSourceToken());
  const passwordHash = await hasher.hash(PASSWORD);
  const sockets: Socket[] = [];

  await cleanUp(
    dataSource,
    'TRUNCATE "words", "theme_translations", "themes" RESTART IDENTITY CASCADE',
  );
  const [{ id: themeId }] = (await dataSource.query(
    `INSERT INTO "themes" ("code") VALUES ('animals') RETURNING "id"`,
  )) as [{ id: number }];
  for (const text of words) {
    await dataSource.query(
      `INSERT INTO "words" ("themeId", "language", "text", "textNorm") VALUES ($1, 'en', $2::varchar, lower($2::varchar))`,
      [themeId, text],
    );
  }

  const rest = (player: Player, path: string) =>
    request(first.app.getHttpServer())
      .post(`/api/v1${path}`)
      .set('Authorization', `Bearer ${player.token}`);

  const signIn = async (email: string) => {
    const { body } = await request(first.app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email, password: PASSWORD })
      .expect(200);
    return (body as { accessToken: string }).accessToken;
  };

  const connect = async (player: Player, instance: Pick<Instance, 'url'> = first) => {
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

  return {
    first,
    second,
    dataSource,
    themeId,
    rest,
    connect,
    async insertPlayer(nickname) {
      const email = `${nickname.toLowerCase()}@example.com`;
      const [{ id }] = (await dataSource.query(
        `INSERT INTO "users" ("email", "nickname", "nicknameNorm", "role", "dataConsentAt",
           "passwordHash", "activatedAt")
         VALUES ($1, $2::varchar, lower($2::varchar), 'player', now(), $3, now()) RETURNING "id"`,
        [email, nickname, passwordHash],
      )) as [{ id: string }];
      return { id, email, token: await signIn(email) };
    },
    async signIn(player) {
      return { ...player, token: await signIn(player.email) };
    },
    async lobby(teams, settings = {}) {
      const host = teams[0]![0];
      const { body } = await rest(host, '/rooms')
        .send({ language: 'en', themeId, roundSeconds: 60, ...settings })
        .expect(201);
      const { code } = body as { code: string };
      const socketOf = new Map<string, Socket>();
      for (const [index, [player, teamNo]] of teams.entries()) {
        if (player !== host) await rest(player, `/rooms/${code}/join`).expect(200);
        const socket = await connect(player, index % 2 === 0 ? first : second);
        socketOf.set(player.id, socket);
        if (teamNo !== null) {
          expect(await send(socket, 'team:join', { code, teamNo })).toEqual({ ok: true });
        }
      }
      return { code, socketOf };
    },
    disconnectAll() {
      sockets.splice(0).forEach((socket) => socket.disconnect());
    },
    async close() {
      // A socket that goes starts a presence check, which may pause a game and
      // broadcast it: let that end before the apps close their Redis clients.
      sockets.splice(0).forEach((socket) => socket.disconnect());
      await sleep(CLOSE_SETTLE_MS);
      // A finished game is recorded in the background: left unrecorded, the
      // next file's app would record it on its start, while that file cleans up.
      const deadline = Date.now() + STATS_SETTLE_MS;
      while (Date.now() < deadline) {
        const [{ pending }] = (await dataSource.query(
          `SELECT count(*)::int AS "pending" FROM "games"
           WHERE "status" = 'finished' AND "statsRecordedAt" IS NULL`,
        )) as [{ pending: number }];
        if (pending === 0) break;
        await sleep(50);
      }
      await first.app.close();
      await second.app.close();
    },
  };
}
