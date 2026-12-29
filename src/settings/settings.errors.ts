import { ServiceUnavailableException } from '@nestjs/common';

import { SETTINGS_ERROR_CODES } from './settings.constants.js';

// The message is English text for developers; the frontend shows `code`.

/** The maintenance mode is on: no room is created and no game starts. */
export const maintenanceMode = () =>
  new ServiceUnavailableException('The server is under maintenance', {
    errorCode: SETTINGS_ERROR_CODES.maintenanceMode,
  });
