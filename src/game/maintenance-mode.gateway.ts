import { Inject, Logger, type OnModuleDestroy } from '@nestjs/common';
import {
  WebSocketGateway,
  WebSocketServer,
  type OnGatewayConnection,
  type OnGatewayInit,
} from '@nestjs/websockets';

import type { Redis } from 'ioredis';
import type { Namespace, Socket } from 'socket.io';

import { REDIS_CLIENT } from '../redis/redis.module.js';
import { MaintenanceModeService } from '../settings/maintenance-mode.service.js';
import { MAINTENANCE_CHANNEL } from '../settings/settings.constants.js';
import { GAME_NAMESPACE, SERVER_EVENTS } from './game.constants.js';
import type { ServerMaintenance } from './game.types.js';

/**
 * Warns the players of the maintenance mode (decisions of 29.12.2026):
 * `server:maintenance` goes to every socket when it changes, and to each new
 * socket while it is on. A change comes on a Redis channel that every
 * instance listens to, so each tells only its own sockets; what it tells is
 * read from PostgreSQL, which holds the mode.
 */
@WebSocketGateway({ namespace: GAME_NAMESPACE })
export class MaintenanceModeGateway
  implements OnGatewayInit<Namespace>, OnGatewayConnection, OnModuleDestroy
{
  private readonly logger = new Logger(MaintenanceModeGateway.name);
  /** A connection of its own: a subscribed client runs no other command. */
  private readonly subscriber: Redis;

  @WebSocketServer()
  server!: Namespace;

  constructor(
    @Inject(REDIS_CLIENT) redis: Redis,
    private readonly maintenance: MaintenanceModeService,
  ) {
    this.subscriber = redis.duplicate();
  }

  afterInit(): void {
    this.subscriber.on('error', (error: Error) =>
      this.logger.error(`Redis subscriber error: ${error.message}`),
    );
    this.subscriber.on('message', (channel: string) => {
      if (channel === MAINTENANCE_CHANNEL) void this.announce();
    });
    this.subscriber.subscribe(MAINTENANCE_CHANNEL).catch((error: unknown) => {
      this.logger.error('Could not listen to the maintenance mode changes', error);
    });
  }

  async onModuleDestroy(): Promise<void> {
    await this.subscriber.quit().catch(() => this.subscriber.disconnect());
  }

  async handleConnection(socket: Socket): Promise<void> {
    try {
      if (await this.maintenance.isOn()) {
        socket.emit(SERVER_EVENTS.serverMaintenance, { enabled: true } satisfies ServerMaintenance);
      }
    } catch (error) {
      this.logger.error('Could not read the maintenance mode', error);
    }
  }

  /** Tells this instance's sockets whether the mode is on. */
  private async announce(): Promise<void> {
    try {
      const enabled = await this.maintenance.isOn();
      this.server.local.emit(SERVER_EVENTS.serverMaintenance, {
        enabled,
      } satisfies ServerMaintenance);
      this.logger.log(`The maintenance mode is ${enabled ? 'on' : 'off'}`);
    } catch (error) {
      this.logger.error('Could not read the maintenance mode', error);
    }
  }
}
