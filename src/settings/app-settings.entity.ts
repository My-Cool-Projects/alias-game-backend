import { Check, Column, Entity, PrimaryColumn, UpdateDateColumn } from 'typeorm';

import { APP_SETTINGS_ID } from './settings.constants.js';

/**
 * The settings of the whole server, in one row (its id is always 1). For now
 * the maintenance mode (game rules, section 13: no new rooms, running games
 * finish; decisions of 29.12.2026); the defaults the administrators set
 * (sprint 7) go here too.
 */
@Entity('app_settings')
@Check('appSettingsSingleRowCheck', `"id" = ${APP_SETTINGS_ID}`)
@Check('appSettingsMaintenanceSinceCheck', `("maintenanceSince" IS NULL) = (NOT "maintenance")`)
export class AppSettings {
  @PrimaryColumn({ name: 'id', type: 'smallint', primaryKeyConstraintName: 'appSettingsPk' })
  id!: number;

  /** No room is created and no game starts; running games finish. */
  @Column({ name: 'maintenance', type: 'boolean', default: false })
  maintenance!: boolean;

  /** When the maintenance mode was turned on; null while it is off. */
  @Column({ name: 'maintenanceSince', type: 'timestamptz', nullable: true })
  maintenanceSince!: Date | null;

  @UpdateDateColumn({ name: 'updatedAt', type: 'timestamptz' })
  updatedAt!: Date;
}
