import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { AppSettings } from './app-settings.entity.js';
import { MaintenanceModeService } from './maintenance-mode.service.js';

/**
 * The server's settings: for now the maintenance mode, which rooms and the
 * game check, and the CLI turns on and off. Needs the global Redis client.
 */
@Module({
  imports: [TypeOrmModule.forFeature([AppSettings])],
  providers: [MaintenanceModeService],
  exports: [MaintenanceModeService],
})
export class SettingsModule {}
