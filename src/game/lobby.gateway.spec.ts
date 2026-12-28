import { Subject } from 'rxjs';
import type { Namespace } from 'socket.io';

import type { ChatService } from '../chat/chat.service.js';
import type { RoomsService } from '../rooms/rooms.service.js';
import type { RoomChange, RoomView } from '../rooms/rooms.types.js';
import type { GameService } from './game.service.js';
import { LobbyGateway } from './lobby.gateway.js';

const ROOM = {
  code: 'K7P2QX9M',
  version: 4,
  players: [{ userId: 'alice' }, { userId: 'bob' }],
} as unknown as RoomView;

/**
 * A namespace that records what the gateway asks of it: which sockets join or
 * leave, and to whom snapshots go.
 */
function fakeServer(onlineUserIds: string[]) {
  const calls: unknown[] = [];
  const operator = (targets: unknown) => {
    const except: unknown[] = [];
    const self = {
      except: (room: unknown) => {
        except.push(room);
        return self;
      },
      socketsJoin: (room: unknown) => calls.push({ join: room, of: targets }),
      socketsLeave: (room: unknown) => calls.push({ leave: room, of: targets }),
      emit: (event: string, payload: unknown) =>
        calls.push({ emit: event, to: targets, except, payload }),
      fetchSockets: async () =>
        onlineUserIds.map((userId) => ({ data: { session: { userId, sid: 's' } } })),
    };
    return self;
  };
  const server = { in: operator, to: operator } as unknown as Namespace;
  return { server, calls };
}

function setup(onlineUserIds: string[] = ['alice', 'bob']) {
  const changes = new Subject<RoomChange>();
  const rooms = { changed$: changes, get: vi.fn().mockResolvedValue(ROOM) };
  const history = { code: ROOM.code, messages: [] };
  const chat = { findHistory: vi.fn().mockResolvedValue(history) };
  // passOn never asks for the game state.
  const gateway = new LobbyGateway(
    rooms as unknown as RoomsService,
    {} as GameService,
    chat as unknown as ChatService,
  );
  const { server, calls } = fakeServer(onlineUserIds);
  gateway.server = server;
  gateway.afterInit();
  /** Reports the change and waits for the gateway to pass it on. */
  const report = async (change: RoomChange) => {
    changes.next(change);
    await new Promise((resolve) => setImmediate(resolve));
  };
  return { report, calls, rooms };
}

describe('LobbyGateway', () => {
  it('sends the snapshot of a join to the room and to the sockets of who joined', async () => {
    const { report, calls } = setup(['alice']);

    await report({ code: ROOM.code, joined: 'bob' });

    expect(calls).toEqual([
      { join: 'room:K7P2QX9M', of: 'user:bob' },
      {
        emit: 'room:state',
        // The Redis adapter may move bob's sockets into the room after this.
        to: ['room:K7P2QX9M', 'user:bob'],
        except: [],
        payload: expect.objectContaining({
          version: 4,
          players: [
            { userId: 'alice', online: true },
            { userId: 'bob', online: false },
          ],
        }),
      },
      // Then only who joined gets the chat so far.
      {
        emit: 'chat:history',
        to: 'user:bob',
        except: [],
        payload: { code: ROOM.code, messages: [] },
      },
    ]);
  });

  it('sends the snapshot of a leave to the room but not to who left', async () => {
    const { report, calls } = setup();

    await report({ code: ROOM.code, left: 'bob' });

    // No history: nobody joined.
    expect(calls).toEqual([
      { leave: 'room:K7P2QX9M', of: 'user:bob' },
      expect.objectContaining({ emit: 'room:state', to: 'room:K7P2QX9M', except: ['user:bob'] }),
    ]);
  });

  it('tells a removed player why, before their sockets leave the room', async () => {
    const { report, calls } = setup();

    await report({ code: ROOM.code, left: 'bob', kicked: true });

    expect(calls.slice(0, 2)).toEqual([
      { emit: 'room:kicked', to: 'user:bob', except: [], payload: { code: 'K7P2QX9M' } },
      { leave: 'room:K7P2QX9M', of: 'user:bob' },
    ]);
  });

  it('sends no snapshot of a room that closed', async () => {
    const { report, calls, rooms } = setup();

    await report({ code: ROOM.code, left: 'alice', closed: true });

    expect(calls).toEqual([{ leave: 'room:K7P2QX9M', of: 'user:alice' }]);
    expect(rooms.get).not.toHaveBeenCalled();
  });
});
