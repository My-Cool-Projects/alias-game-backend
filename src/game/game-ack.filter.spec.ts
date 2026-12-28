import { ConflictException, Logger, type ArgumentsHost } from '@nestjs/common';
import { WsException } from '@nestjs/websockets';

import { GameAckFilter } from './game-ack.filter.js';

function host(ack: unknown) {
  const client = { emit: vi.fn() };
  const args = [client, { code: 'K7P2QX9M' }, ack, 'room:join'];
  return {
    client,
    host: {
      getArgByIndex: (index: number) => args[index],
      switchToWs: () => ({ getClient: () => client }),
    } as unknown as ArgumentsHost,
  };
}

describe('GameAckFilter', () => {
  let logError: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    logError = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });

  it('answers an HttpException in the acknowledgement, with its code', () => {
    const ack = vi.fn();

    new GameAckFilter().catch(
      new ConflictException('Full', { errorCode: 'ROOM_FULL' }),
      host(ack).host,
    );

    expect(ack).toHaveBeenCalledWith({ ok: false, code: 'ROOM_FULL' });
  });

  it("answers the authentication guard's WsException with its errorCode", () => {
    const ack = vi.fn();
    const refusal = new WsException({
      status: 'error',
      statusCode: 401,
      errorCode: 'SESSION_ENDED',
    });

    new GameAckFilter().catch(refusal, host(ack).host);

    expect(ack).toHaveBeenCalledWith({ ok: false, code: 'SESSION_ENDED' });
  });

  it('answers anything else with INTERNAL_ERROR and nothing of the error, and logs it', () => {
    const ack = vi.fn();

    new GameAckFilter().catch(new Error('connection to 10.0.0.5 refused'), host(ack).host);

    expect(ack).toHaveBeenCalledWith({ ok: false, code: 'INTERNAL_ERROR' });
    expect(logError).toHaveBeenCalled();
  });

  it('sends the refusal as an exception event without an acknowledgement', () => {
    const { client, host: withoutAck } = host(undefined);

    new GameAckFilter().catch(
      new ConflictException('Full', { errorCode: 'ROOM_FULL' }),
      withoutAck,
    );

    expect(client.emit).toHaveBeenCalledWith('exception', { ok: false, code: 'ROOM_FULL' });
  });
});
