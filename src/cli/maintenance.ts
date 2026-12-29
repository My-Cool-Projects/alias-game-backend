import { NestFactory } from '@nestjs/core';

import { MaintenanceModeService } from '../settings/maintenance-mode.service.js';
import { CliModule } from './cli.module.js';
import { MAINTENANCE_USAGE, parseMaintenanceArgs, runMaintenance } from './maintenance-command.js';

/**
 * `npm run maintenance -- on|off|status`: the maintenance mode, until the
 * admin API of sprint 7 sets it (decisions of 29.12.2026). See
 * runMaintenance().
 *
 * Exit codes: 0 done, 2 wrong usage. An unexpected error (the database down,
 * say) is thrown, so Node prints it and exits with 1.
 */
async function main(): Promise<number> {
  const action = parseMaintenanceArgs(process.argv.slice(2));
  if (action === null) {
    process.stderr.write(`${MAINTENANCE_USAGE}\n`);
    return 2;
  }
  const app = await NestFactory.createApplicationContext(CliModule, {
    logger: false,
    abortOnError: false,
  });
  try {
    await runMaintenance(action, app.get(MaintenanceModeService), {
      out: (text) => process.stdout.write(text),
    });
    return 0;
  } finally {
    await app.close();
  }
}

process.exitCode = await main();
