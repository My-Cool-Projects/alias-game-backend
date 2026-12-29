import { getQueueToken } from '@nestjs/bullmq';

import type { Queue } from 'bullmq';
import request from 'supertest';
import { DataSource } from 'typeorm';

import { CLEAN_UP_JOB, MAINTENANCE_QUEUE } from './../src/maintenance/maintenance.constants.js';
import { MaintenanceService } from './../src/maintenance/maintenance.service.js';
import { cleanUp } from './support/database.js';
import { startGameRoom, type GameRoomKit, type Player } from './support/game-room.js';
import { eventually } from './support/game-socket.js';

interface RoomRow {
  status: string;
  emptySince: Date | null;
  closedAt: Date | null;
}

// The scheduled clean-up (technical spec, A9): a lobby none of whose players
// has been online for 30 minutes closes, so its players may join another
// room. Two instances share PostgreSQL and Redis, from Testcontainers; the
// schedule is off in tests (MAINTENANCE_JOBS_ENABLED), they run the clean-up.
describe('Maintenance (e2e)', () => {
  let kit: GameRoomKit;
  let dataSource: DataSource;
  let maintenance: MaintenanceService;
  let alice: Player;
  let bob: Player;

  const roomOf = async (code: string) => {
    const [room] = (await dataSource.query(
      `SELECT "status", "emptySince", "closedAt" FROM "rooms" WHERE "code" = $1`,
      [code],
    )) as [RoomRow];
    return room;
  };

  /** Moves the lobby's empty mark back by `minutes`. */
  const emptyFor = async (code: string, minutes: number) => {
    await dataSource.query(
      `UPDATE "rooms" SET "emptySince" = now() - $2 * interval '1 minute' WHERE "code" = $1`,
      [code, minutes],
    );
  };

  /** A room of Alice with Bob in it, over REST: nobody has a socket. */
  const offlineLobby = async () => {
    const { body } = await kit
      .rest(alice, '/rooms')
      .send({ language: 'en', themeId: kit.themeId, roundSeconds: 60 })
      .expect(201);
    const { code } = body as { code: string };
    await kit.rest(bob, `/rooms/${code}/join`).expect(200);
    return code;
  };

  const myRoom = (player: Player) =>
    request(kit.first.app.getHttpServer())
      .get('/api/v1/me/room')
      .set('Authorization', `Bearer ${player.token}`);

  beforeAll(async () => {
    kit = await startGameRoom(['Cat', 'Dog']);
    dataSource = kit.dataSource;
    maintenance = kit.first.app.get(MaintenanceService);
  });

  beforeEach(async () => {
    await cleanUp(dataSource, 'TRUNCATE "users" CASCADE');
    alice = await kit.insertPlayer('Alice');
    bob = await kit.insertPlayer('Bob');
  });

  afterEach(() => {
    kit.disconnectAll();
  });

  afterAll(async () => {
    await kit.close();
  });

  it('closes a lobby nobody has been online in for 30 minutes, and frees its players', async () => {
    const code = await offlineLobby();

    await maintenance.cleanUp();
    expect(await roomOf(code)).toMatchObject({ status: 'lobby', emptySince: expect.any(Date) });

    await emptyFor(code, 31);
    await maintenance.cleanUp();

    expect(await roomOf(code)).toEqual({
      status: 'closed',
      emptySince: null,
      closedAt: expect.any(Date),
    });
    expect(
      await dataSource.query(
        `SELECT 1 FROM "room_players" p JOIN "rooms" r ON r."id" = p."roomId" WHERE r."code" = $1`,
        [code],
      ),
    ).toEqual([]);
    await myRoom(alice).expect(204);
    await request(kit.first.app.getHttpServer())
      .get(`/api/v1/rooms/${code}`)
      .set('Authorization', `Bearer ${alice.token}`)
      .expect(404);
    // In no room any more: a new one, and Bob joins it.
    const { body } = await kit
      .rest(alice, '/rooms')
      .send({ language: 'en', themeId: kit.themeId, roundSeconds: 60 })
      .expect(201);
    await kit.rest(bob, `/rooms/${(body as { code: string }).code}/join`).expect(200);
  });

  it('keeps a lobby empty for less than 30 minutes', async () => {
    const code = await offlineLobby();
    await emptyFor(code, 29);
    const { emptySince } = await roomOf(code);

    await maintenance.cleanUp();

    expect(await roomOf(code)).toEqual({ status: 'lobby', emptySince, closedAt: null });
  });

  it('keeps a lobby with one player online, on another instance', async () => {
    const code = await offlineLobby();
    await emptyFor(code, 31);
    await kit.connect(bob, kit.second);

    await maintenance.cleanUp();

    expect(await roomOf(code)).toEqual({ status: 'lobby', emptySince: null, closedAt: null });
  });

  it('counts a lobby empty again once its players went', async () => {
    const code = await offlineLobby();
    const socket = await kit.connect(alice);
    await maintenance.cleanUp();
    expect((await roomOf(code)).emptySince).toBeNull();

    socket.disconnect();
    const emptySince = await eventually(
      async () => {
        await maintenance.cleanUp();
        return (await roomOf(code)).emptySince;
      },
      (found) => found !== null,
    );
    expect(emptySince).toEqual(expect.any(Date));
  });

  it('starts over when a player joins the lobby', async () => {
    const code = await offlineLobby();
    await kit.rest(bob, `/rooms/${code}/leave`).expect(204);
    await emptyFor(code, 31);

    // Bob joins, and has yet to connect when the clean-up runs.
    await kit.rest(bob, `/rooms/${code}/join`).expect(200);
    expect((await roomOf(code)).emptySince).toBeNull();
    await maintenance.cleanUp();

    expect(await roomOf(code)).toMatchObject({ status: 'lobby', emptySince: expect.any(Date) });
  });

  it('leaves a room that is not in its lobby', async () => {
    const code = await offlineLobby();
    await dataSource.query(`UPDATE "rooms" SET "status" = 'playing' WHERE "code" = $1`, [code]);

    await maintenance.cleanUp();

    expect(await roomOf(code)).toEqual({ status: 'playing', emptySince: null, closedAt: null });
  });

  it('runs the clean-up as a job of the maintenance queue', async () => {
    const code = await offlineLobby();
    await maintenance.cleanUp();
    await emptyFor(code, 31);

    const queue = kit.first.app.get<Queue>(getQueueToken(MAINTENANCE_QUEUE));
    await queue.add(CLEAN_UP_JOB, {});

    expect(
      await eventually(
        async () => (await roomOf(code)).status,
        (status) => status === 'closed',
      ),
    ).toBe('closed');
  });

  describe('expired tokens', () => {
    /** An email link of Alice that expires `days` from now (negative: expired). */
    const insertLink = async (days: number) => {
      const [{ id }] = (await dataSource.query(
        `INSERT INTO "email_tokens" ("userId", "purpose", "tokenHash", "expiresAt")
         VALUES ($1, 'passwordReset', md5(random()::text) || md5(random()::text),
           now() + $2 * interval '1 day')
         RETURNING "id"`,
        [alice.id, days],
      )) as [{ id: string }];
      return id;
    };

    /** A refresh token family of Alice, with one token, that expires `days` from now. */
    const insertFamily = async (days: number) => {
      const id = `family-${days}`;
      await dataSource.query(
        `INSERT INTO "refresh_token_families" ("id", "userId", "createdAt", "expiresAt")
         VALUES ($1, $2, now() - interval '40 days', now() + $3 * interval '1 day')`,
        [id, alice.id, days],
      );
      await dataSource.query(
        `INSERT INTO "refresh_tokens" ("id", "familyId", "createdAt", "expiresAt")
         VALUES ($1, $1, now() - interval '40 days', now() + $2 * interval '1 day')`,
        [id, days],
      );
      return id;
    };

    const ids = async (table: string, among: string[]) =>
      (
        (await dataSource.query(`SELECT "id" FROM "${table}" WHERE "id" = ANY($1) ORDER BY "id"`, [
          among,
        ])) as { id: string }[]
      ).map((row) => row.id);

    it('deletes links and refresh token families expired over a week ago', async () => {
      const links = [await insertLink(-8), await insertLink(-6), await insertLink(1)];
      const families = [await insertFamily(-8), await insertFamily(-6), await insertFamily(1)];

      await maintenance.cleanUp();

      expect(await ids('email_tokens', links)).toEqual([links[1], links[2]].sort());
      expect(await ids('refresh_token_families', families)).toEqual(
        [families[1], families[2]].sort(),
      );
      // The tokens of a family go with it.
      expect(await ids('refresh_tokens', families)).toEqual([families[1], families[2]].sort());
      // Alice's own sign-in is untouched.
      await myRoom(alice).expect(204);
    });
  });
});
