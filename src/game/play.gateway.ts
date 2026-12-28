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
import { ChatMessageDto } from './dto/chat-message.dto.js';
import { GameAckFilter } from './game-ack.filter.js';
import {
  CLIENT_EVENTS,
  GAME_NAMESPACE,
  roomChannel,
  SERVER_EVENTS,
  userRoom,
} from './game.constants.js';
import { GameService } from './game.service.js';
import type { GameAck, GameChange } from './game.types.js';
import { requireUserId } from './socket-user.js';

const OK: GameAck = { ok: true };

/**
 * The game on the game channel: the host starts it, the explainer starts
 * their round and skips words, guessers answer, and the room's sockets get the game's snapshot (`game:state`)
 * after every change, with the events of the change, on every instance
 * (Redis adapter). The word goes to the explainer's sockets only. The rules
 * are GameService's.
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

  /** The explainer starts their ready round; they get the word, the room the deadline. */
  @Can.Anyone()
  @SubscribeMessage(CLIENT_EVENTS.roundStart)
  async startRound(
    @ConnectedSocket() socket: Socket,
    @MessageBody() { code }: RoomCodeParamDto,
  ): Promise<GameAck> {
    await this.game.startRound(requireUserId(socket), code);
    return OK;
  }

  /** The explainer skips the word; they get the next one. */
  @Can.Anyone()
  @SubscribeMessage(CLIENT_EVENTS.wordSkip)
  async skip(
    @ConnectedSocket() socket: Socket,
    @MessageBody() { code }: RoomCodeParamDto,
  ): Promise<GameAck> {
    await this.game.skip(requireUserId(socket), code);
    return OK;
  }

  /**
   * A guesser of the explaining team answers. Acknowledged whether right or
   * wrong; a right answer reaches the room as `word:guessed`.
   */
  @Can.Anyone()
  @SubscribeMessage(CLIENT_EVENTS.chatMessage)
  async answer(
    @ConnectedSocket() socket: Socket,
    @MessageBody() { code, text }: ChatMessageDto,
  ): Promise<GameAck> {
    await this.game.answer(requireUserId(socket), code, text);
    return OK;
  }

  private async passOn(change: GameChange): Promise<void> {
    const { code, roundStarted, wordGuessed, wordSkipped, scoreUpdated, word } = change;
    const { roundEnded, gameEnded } = change;
    const channel = roomChannel(code);
    // The events in the order they happened; the snapshot then confirms them.
    if (wordGuessed) this.server.to(channel).emit(SERVER_EVENTS.wordGuessed, wordGuessed);
    if (wordSkipped) this.server.to(channel).emit(SERVER_EVENTS.wordSkipped, wordSkipped);
    if (scoreUpdated) this.server.to(channel).emit(SERVER_EVENTS.scoreUpdated, scoreUpdated);
    if (roundEnded) this.server.to(channel).emit(SERVER_EVENTS.roundEnded, roundEnded);
    if (gameEnded) {
      // No snapshot follows: the game no longer runs, the room gets room:state.
      this.server.to(channel).emit(SERVER_EVENTS.gameEnded, gameEnded);
      return;
    }
    if (roundStarted) this.server.to(channel).emit(SERVER_EVENTS.roundStarted, roundStarted);
    if (word) {
      this.server.to(userRoom(word.userId)).emit(SERVER_EVENTS.wordAssigned, word.assigned);
    }
    try {
      const state = await this.game.findState(code);
      if (state) this.server.to(channel).emit(SERVER_EVENTS.gameState, state);
    } catch (error) {
      this.logger.error(`Could not send the game state of room ${code}`, error);
    }
  }
}
