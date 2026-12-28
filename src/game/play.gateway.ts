import { Can } from '@nestjs/authorization';
import { Logger, UseFilters, type OnModuleDestroy } from '@nestjs/common';
import {
  ConnectedSocket,
  MessageBody,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
  type OnGatewayConnection,
  type OnGatewayInit,
} from '@nestjs/websockets';

import type { Subscription } from 'rxjs';
import type { Namespace, Socket } from 'socket.io';

import { RoomCodeParamDto } from '../rooms/dto/room-code-param.dto.js';
import { RoomsService } from '../rooms/rooms.service.js';
import type { RoomChange } from '../rooms/rooms.types.js';
import { ChatMessageDto } from './dto/chat-message.dto.js';
import { GameAckFilter } from './game-ack.filter.js';
import {
  CLIENT_EVENTS,
  GAME_NAMESPACE,
  roomChannel,
  roomCodeOf,
  SERVER_EVENTS,
  userRoom,
} from './game.constants.js';
import { GameService } from './game.service.js';
import type { GameAck, GameChange } from './game.types.js';
import { requireUserId, userIdOf } from './socket-user.js';

const OK: GameAck = { ok: true };

/**
 * Presence checks of one room in a row: each reads who is connected again
 * after a change, and stops when nothing changes (GameService.syncPresence).
 */
const MAX_PRESENCE_CHECKS = 5;

/**
 * The game on the game channel: the host starts it, the explainer starts
 * their round and skips words, guessers answer, and the room's sockets get
 * the game's snapshot (`game:state`) after every change, with the events of
 * the change, on every instance (Redis adapter). The word goes to the
 * explainer's sockets only. The rules are GameService's.
 *
 * When a player's socket connects or goes, or a player leaves or comes back
 * to the room, the game is told who is connected, on any instance, for its
 * pauses (game rules, section 13).
 */
@WebSocketGateway({ namespace: GAME_NAMESPACE })
@UseFilters(GameAckFilter)
export class PlayGateway implements OnGatewayInit<Namespace>, OnGatewayConnection, OnModuleDestroy {
  private readonly logger = new Logger(PlayGateway.name);
  private changes: Subscription | undefined;
  private roomChanges: Subscription | undefined;

  @WebSocketServer()
  server!: Namespace;

  constructor(
    private readonly game: GameService,
    private readonly rooms: RoomsService,
  ) {}

  afterInit(): void {
    this.changes = this.game.changed$.subscribe((change) => void this.passOn(change));
    this.roomChanges = this.rooms.changed$.subscribe((change) => this.onRoomChange(change));
  }

  onModuleDestroy(): void {
    this.changes?.unsubscribe();
    this.roomChanges?.unsubscribe();
  }

  /**
   * A player's socket connected: they may be back in their game. When it
   * goes, they may have no other: the room is the one of the socket's
   * channels then (it is out of them once gone), or the one found now.
   */
  async handleConnection(socket: Socket): Promise<void> {
    const userId = userIdOf(socket);
    if (!userId) return;
    let channels: string[] = [];
    // Before any await: the socket may go while the room is looked up.
    socket.on('disconnecting', () => {
      channels = [...socket.rooms];
    });
    const found = this.rooms.findCodeOfUser(userId).catch((error: unknown) => {
      this.logger.error(`Could not find the room of user ${userId}`, error);
      return null;
    });
    socket.on('disconnect', () => {
      void found.then(async (code) => {
        const room = roomCodeOf(channels) ?? code;
        if (room) await this.checkPresence(room);
      });
    });
    const code = await found;
    if (code) await this.checkPresence(code);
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
    if (change.checkPresence) await this.checkPresence(code);
  }

  /** A player left or came back to a room, or its last player left it. */
  private onRoomChange({ code, joined, left, closed }: RoomChange): void {
    if (joined || left || closed) void this.checkPresence(code);
  }

  /**
   * Tells the room's running game which of its players have a socket, on any
   * instance, until that changes nothing: who is connected is read before the
   * game's lock, so a change made on a stale reading is put right by the next.
   */
  private async checkPresence(code: string): Promise<void> {
    try {
      for (let check = 0; check < MAX_PRESENCE_CHECKS; check++) {
        const playerIds = await this.game.findPlayerIds(code);
        if (!playerIds) return;
        const sockets = await this.server.in(playerIds.map(userRoom)).fetchSockets();
        const online = new Set(sockets.map(userIdOf).filter((id) => id !== undefined));
        if (!(await this.game.syncPresence(code, online))) return;
      }
      this.logger.warn(
        `Presence of room ${code} still changing after ${MAX_PRESENCE_CHECKS} checks`,
      );
    } catch (error) {
      this.logger.error(`Could not check who is connected in room ${code}`, error);
    }
  }
}
