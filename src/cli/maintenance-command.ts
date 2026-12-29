import type { MaintenanceModeService } from '../settings/maintenance-mode.service.js';

export const MAINTENANCE_USAGE = 'Usage: npm run maintenance -- on|off|status';

/** What the command does. */
export type MaintenanceAction = 'on' | 'off' | 'status';

/** Where the command writes. */
export interface CommandOutput {
  out(text: string): void;
}

/** The action the arguments name; null for wrong usage (exit code 2, before any connection). */
export function parseMaintenanceArgs(args: string[]): MaintenanceAction | null {
  const [action, ...rest] = args;
  if (rest.length > 0 || (action !== 'on' && action !== 'off' && action !== 'status')) {
    return null;
  }
  return action;
}

/**
 * Turns the maintenance mode on or off, or tells whether it is on. On and
 * off tell the running instances, which warn their players.
 */
export async function runMaintenance(
  action: MaintenanceAction,
  mode: MaintenanceModeService,
  output: CommandOutput,
): Promise<void> {
  if (action === 'status') {
    output.out(`The maintenance mode is ${(await mode.isOn()) ? 'on' : 'off'}.\n`);
    return;
  }
  const changed = await mode.set(action === 'on');
  output.out(
    changed
      ? `The maintenance mode is now ${action}.\n`
      : `The maintenance mode was already ${action}; the players were warned again.\n`,
  );
}
