import type { INestApplicationContext } from '@nestjs/common';
import { Test } from '@nestjs/testing';

import { CliModule } from './../src/cli/cli.module.js';
import { runMaintenance, type MaintenanceAction } from './../src/cli/maintenance-command.js';
import type { ServerMaintenance } from './../src/game/game.types.js';
import { MaintenanceModeService } from './../src/settings/maintenance-mode.service.js';
import { cleanUp } from './support/database.js';
import { startGameRoom, type GameRoomKit, type Player } from './support/game-room.js';
import { waitFor } from './support/game-socket.js';

// `npm run maintenance -- on|off|status` runs in a process of its own, with
// the CLI's module: it changes the mode in PostgreSQL and the running
// instances warn their sockets. PostgreSQL and Redis come from Testcontainers.
describe('maintenance (e2e)', () => {
  let cli: INestApplicationContext;
  let kit: GameRoomKit;
  let alice: Player;
  let out: string;

  const run = (action: MaintenanceAction) =>
    runMaintenance(action, cli.get(MaintenanceModeService), { out: (text) => (out += text) });

  const createRoom = () =>
    kit.rest(alice, '/rooms').send({ language: 'en', themeId: kit.themeId, roundSeconds: 60 });

  beforeAll(async () => {
    kit = await startGameRoom(['Cat', 'Dog']);
    cli = await (await Test.createTestingModule({ imports: [CliModule] }).compile()).init();
  }, 120_000);

  beforeEach(async () => {
    out = '';
    await cleanUp(kit.dataSource, 'TRUNCATE "users" CASCADE');
    alice = await kit.insertPlayer('Alice');
  });

  afterEach(async () => {
    kit.disconnectAll();
    await kit.first.app.get(MaintenanceModeService).set(false);
  });

  afterAll(async () => {
    await cli?.close();
    await kit?.close();
  });

  it('turns the mode on for the running instances, and off again', async () => {
    const socket = await kit.connect(alice, kit.second);
    const warned = waitFor<ServerMaintenance>(socket, 'server:maintenance');

    await run('on');

    expect(out).toBe('The maintenance mode is now on.\n');
    expect(await warned).toEqual({ enabled: true });
    await createRoom().expect(503);
    await run('status');
    expect(out).toContain('The maintenance mode is on.\n');

    // The socket may hear "on" twice: as it connects and from the command.
    const ended = new Promise<void>((resolve) => {
      socket.on('server:maintenance', ({ enabled }: ServerMaintenance) => {
        if (!enabled) resolve();
      });
    });
    await run('off');

    await ended;
    await createRoom().expect(201);
  });
});
