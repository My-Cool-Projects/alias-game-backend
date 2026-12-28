import { AddressInfo } from 'node:net';

import { PasswordHasher } from '@nestjs/authentication';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';

import type { Socket } from 'socket.io-client';

import { AppModule } from '../../src/app.module.js';
import { configureApp, configureWebSockets } from '../../src/app.setup.js';
import { GAME_NAMESPACE } from '../../src/game/game.constants.js';
import type { RoomState } from '../../src/game/game.types.js';

/** An app instance listening on a free port, with the URL of its game namespace. */
export interface Instance {
  app: INestApplication;
  url: string;
}

/**
 * Starts the whole app with sockets, as main.ts does. Instances started in one
 * test file share PostgreSQL and Redis, as behind a load balancer.
 */
export async function startApp(hasher: PasswordHasher): Promise<Instance> {
  const moduleFixture = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(PasswordHasher)
    .useValue(hasher)
    .compile();
  const app = moduleFixture.createNestApplication();
  configureApp(app);
  await configureWebSockets(app);
  await app.listen(0, '127.0.0.1');
  const { port } = app.getHttpServer().address() as AddressInfo;
  return { app, url: `http://127.0.0.1:${port}${GAME_NAMESPACE}` };
}

export function waitFor<T = unknown>(socket: Socket, event: string): Promise<T> {
  return new Promise((resolve) => socket.once(event, resolve));
}

/** The next room:state that satisfies the check; earlier ones are skipped. */
export function stateWhere(
  socket: Socket,
  check: (state: RoomState) => boolean,
): Promise<RoomState> {
  return new Promise((resolve) => {
    const listener = (state: RoomState) => {
      if (!check(state)) return;
      socket.off('room:state', listener);
      resolve(state);
    };
    socket.on('room:state', listener);
  });
}

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Polls until the value satisfies the check: the server finishes a connection after the client sees it. */
export async function eventually<T>(
  read: () => Promise<T>,
  check: (value: T) => boolean,
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const value = await read();
    if (check(value) || attempt === 50) return value;
    await sleep(20);
  }
}

/** Sends the event and gives its acknowledgement. */
export function send(socket: Socket, event: string, data?: unknown): Promise<unknown> {
  return new Promise((resolve) => {
    if (data === undefined) socket.emit(event, resolve);
    else socket.emit(event, data, resolve);
  });
}
