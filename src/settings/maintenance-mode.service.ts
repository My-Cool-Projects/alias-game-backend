import { Inject, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';

import type { Redis } from 'ioredis';
import { Repository } from 'typeorm';

import { REDIS_CLIENT } from '../redis/redis.module.js';
import { AppSettings } from './app-settings.entity.js';
import { APP_SETTINGS_ID, MAINTENANCE_CHANNEL } from './settings.constants.js';
import { maintenanceMode } from './settings.errors.js';

/**
 * The maintenance mode (game rules, section 13; decisions of 29.12.2026): no
 * room is created and no game starts; lobbies stay open and running games
 * finish. PostgreSQL holds it and every check reads it there, so an instance
 * that missed a change on the Redis channel still refuses what it must; the
 * channel only tells the instances to warn their sockets.
 */
@Injectable()
export class MaintenanceModeService {
  constructor(
    @InjectRepository(AppSettings) private readonly settings: Repository<AppSettings>,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
  ) {}

  async isOn(): Promise<boolean> {
    const row = await this.settings.findOne({
      select: { id: true, maintenance: true },
      where: { id: APP_SETTINGS_ID },
    });
    return row?.maintenance ?? false;
  }

  /** Throws MAINTENANCE_MODE (503) while the mode is on. */
  async assertOff(): Promise<void> {
    if (await this.isOn()) throw maintenanceMode();
  }

  /**
   * Turns the mode on or off: false when it already was. The instances are
   * told either way, so a repeated call warns the sockets an earlier one
   * may have missed.
   */
  async set(on: boolean): Promise<boolean> {
    const { affected } = await this.settings
      .createQueryBuilder()
      .update(AppSettings)
      .set({ maintenance: on, maintenanceSince: on ? () => 'now()' : null })
      .where('"id" = :id AND "maintenance" <> :on', { id: APP_SETTINGS_ID, on })
      .execute();
    await this.redis.publish(MAINTENANCE_CHANNEL, on ? 'on' : 'off');
    return affected === 1;
  }
}
