/** The id of the one row of `app_settings`. */
export const APP_SETTINGS_ID = 1;

/**
 * The Redis channel that tells every instance the maintenance mode changed
 * (by a CLI command, later the admin API): each tells its own sockets.
 */
export const MAINTENANCE_CHANNEL = 'server:maintenance';

/** Values of `code` in the settings' error bodies (see settings.errors.ts). */
export const SETTINGS_ERROR_CODES = {
  maintenanceMode: 'MAINTENANCE_MODE',
} as const;
