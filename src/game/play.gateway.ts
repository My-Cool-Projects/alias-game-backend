import { Can } from '@nestjs/authorization';
import { Logger, UseFilters, type OnModuleDestroy } from '@nestjs/common';
import {
  ConnectedSocket,
  MessageBody,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
  type OnGatewayInit,
} from '@nestjs/websockets';

import type { Subscription } from 'rxjs';
import type { Namespace, Socket } from 'socket.io';

import { RoomCodeParamDto } from '../rooms/dto/room-code-param.dto.js';
import { GameAckFilter } from './game-ack.filter.js';
import { CLIENT_EVENTS, GAME_NAMESPACE, roomChannel, SERVER_EVENTS } from './game.constants.js';
import { GameService } from './game.service.js';
import type { GameAck, GameChange } from './game.types.js';
import { requireUserId } from './socket-user.js';

const OK: GameAck = { ok: true };

/**
 * The game on the game channel: the host starts it, and the room's sockets
 * get its snapshot (`game:state`) after every change, on every instance
 * (Redis adapter). The rules are GameService's.
 */
@WebSocketGateway({ namespace: GAME_NAMESPACE })
@UseFilters(GameAckFilter)
export class PlayGateway implements OnGatewayInit<Namespace>, OnModuleDestroy {
  private readonly logger = new Logger(PlayGateway.name);
  private changes: Subscription | undefined;

  @WebSocketServer()
  server!: Namespace;

  constructor(private readonly game: GameService) {}

  afterInit(): void {
    this.changes = this.game.changed$.subscribe((change) => void this.passOn(change));
  }

  onModuleDestroy(): void {
    this.changes?.unsubscribe();
  }

  /** The host starts the game; the room gets `room:state` (playing) and `game:state`. */
  @Can.Anyone()
  @SubscribeMessage(CLIENT_EVENTS.gameStart)
  async start(
    @ConnectedSocket() socket: Socket,
    @MessageBody() { code }: RoomCodeParamDto,
  ): Promise<GameAck> {
    await this.game.start(requireUserId(socket), code);
    return OK;
  }

  private async passOn({ code }: GameChange): Promise<void> {
    try {
      const state = await this.game.findState(code);
      if (state) this.server.to(roomChannel(code)).emit(SERVER_EVENTS.gameState, state);
    } catch (error) {
      this.logger.error(`Could not send the game state of room ${code}`, error);
    }
  }
}
