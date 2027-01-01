import { Can } from '@nestjs/authorization';
import {
  Logger,
  UseFilters,
  type BeforeApplicationShutdown,
  type OnModuleDestroy,
} from '@nestjs/common';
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

import { SharedRuns } from '../common/index.js';
import { RoomCodeParamDto } from '../rooms/dto/room-code-param.dto.js';
import { RoomsService } from '../rooms/rooms.service.js';
import type { RoomChange } from '../rooms/rooms.types.js';
import { ChatMessageDto } from './dto/chat-message.dto.js';
import { SkipWordDto } from './dto/skip-word.dto.js';
import { GameAckFilter } from './game-ack.filter.js';
import { GameRecovery } from './game-recovery.service.js';
import {
  CLIENT_EVENTS,
  GAME_NAMESPACE,
  roomChannel,
  roomCodeOf,
  SERVER_EVENTS,
  SHUTDOWN_BATCH_DELAY_MS,
  SHUTDOWN_SOCKET_BATCH,
  userRoom,
} from './game.constants.js';
import { GameService } from './game.service.js';
import type { GameAck, GameChange } from './game.types.js';
import { requireUserId, userIdOf } from './socket-user.js';
import { findSocketsOf } from './user-sockets.js';

const OK: GameAck = { ok: true };

/**
 * Presence checks of one room in a row: each reads who is connected again
 * after a change, and stops when nothing changes (GameService.syncPresence).
 */
const MAX_PRESENCE_CHECKS = 5;

/**
 * The game on the game channel: the host starts it, the explainer starts
 * their round and skips words, players write in the chat, and the room's sockets get
 * the game's snapshot (`game:state`) after every change, with the events of
 * the change, on every instance (Redis adapter). The word goes to the
 * explainer's sockets only. The rules are GameService's.
 *
 * When a player's socket connects or goes, or a player leaves or comes back
 * to the room, the game is told who is connected, on any instance, for its
 * pauses (game rules, section 13).
 *
 * On shutdown its sockets get `server:restarting` and close a batch at a
 * time, so their clients reconnect to other instances spread out.
 */
@WebSocketGateway({ namespace: GAME_NAMESPACE })
@UseFilters(GameAckFilter)
export class PlayGateway
  implements
    OnGatewayInit<Namespace>,
    OnGatewayConnection,
    BeforeApplicationShutdown,
    OnModuleDestroy
{
  private readonly logger = new Logger(PlayGateway.name);
  private changes: Subscription | undefined;
  private roomChanges: Subscription | undefined;
  private lostInstances: Subscription | undefined;
  /** Stopping: sockets that go here reconnect elsewhere, and their new connection checks the game. */
  private shuttingDown = false;
  private readonly presenceChecks = new SharedRuns<void>();

  @WebSocketServer()
  server!: Namespace;

  constructor(
    private readonly game: GameService,
    private readonly rooms: RoomsService,
    private readonly recovery: GameRecovery,
  ) {}

  afterInit(): void {
    this.changes = this.game.changed$.subscribe((change) => void this.passOn(change));
    this.roomChanges = this.rooms.changed$.subscribe((change) => this.onRoomChange(change));
    this.lostInstances = this.recovery.instancesLost$.subscribe(
      (goneForMs) => void this.checkEveryGame(goneForMs),
    );
  }

  onModuleDestroy(): void {
    this.changes?.unsubscribe();
    this.roomChanges?.unsubscribe();
    this.lostInstances?.unsubscribe();
  }

  /** Tells this instance's sockets it stops, then closes them a batch at a time. */
  async beforeApplicationShutdown(): Promise<void> {
    this.shuttingDown = true;
    const sockets = [...this.server.sockets.values()];
    this.server.local.emit(SERVER_EVENTS.serverRestarting, {});
    for (let start = 0; start < sockets.length; start += SHUTDOWN_SOCKET_BATCH) {
      if (start > 0) await new Promise((resolve) => setTimeout(resolve, SHUTDOWN_BATCH_DELAY_MS));
      // The transport closes (after what it still has to send): the client
      // reconnects by itself, unlike after a disconnect by the server.
      for (const socket of sockets.slice(start, start + SHUTDOWN_SOCKET_BATCH)) {
        socket.conn.close();
      }
    }
    if (sockets.length > 0) this.logger.log(`Closed ${sockets.length} sockets for the shutdown`);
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
    @MessageBody() { code, wordNumber }: SkipWordDto,
  ): Promise<GameAck> {
    await this.game.skip(requireUserId(socket), code, wordNumber);
    return OK;
  }

  /**
   * A player writes in the room's chat: a hint, an answer or a plain message.
   * The room gets it as `chat:message`; a right answer then as
   * `word:guessed`. A message sent again (its clientId) is acknowledged
   * without reaching the room twice.
   */
  @Can.Anyone()
  @SubscribeMessage(CLIENT_EVENTS.chatMessage)
  async say(
    @ConnectedSocket() socket: Socket,
    @MessageBody() { code, clientId, text }: ChatMessageDto,
  ): Promise<GameAck> {
    await this.game.say(requireUserId(socket), code, clientId, text);
    return OK;
  }

  private async passOn(change: GameChange): Promise<void> {
    const { code, message, roundStarted, wordGuessed, wordSkipped, scoreUpdated, word } = change;
    const { roundEnded, gameEnded } = change;
    const channel = roomChannel(code);
    if (message) {
      this.server.to(channel).emit(SERVER_EVENTS.chatMessage, message);
      // Nothing but a message: the game is the same, no snapshot follows.
      const onlyMessage = Object.entries(change).every(
        ([key, value]) => key === 'code' || key === 'message' || value === undefined,
      );
      if (onlyMessage) return;
    }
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
   * An instance died unseen, its sockets with it: every running game is told
   * who is connected, one after another. `goneForMs`: how long ago.
   */
  private async checkEveryGame(goneForMs: number): Promise<void> {
    try {
      for (const code of await this.game.findRunningCodes()) {
        await this.checkPresence(code, goneForMs);
      }
    } catch (error) {
      this.logger.error('Could not check the running games for a lost instance', error);
    }
  }

  /**
   * Tells the room's running game which of its players have a socket, on any
   * instance, until that changes nothing: who is connected is read before the
   * game's lock, so a change made on a stale reading is put right by the next.
   *
   * When an instance stops, all players of a room come back at once: those
   * who come during a check share the one after it.
   */
  private checkPresence(code: string, goneForMs = 0): Promise<void> {
    // After a lost instance the check counts the time since: a check of its own.
    const key = goneForMs > 0 ? `${code} gone` : code;
    return this.presenceChecks.run(key, () => this.readPresence(code, goneForMs));
  }

  private async readPresence(code: string, goneForMs: number): Promise<void> {
    if (this.shuttingDown) return;
    try {
      for (let check = 0; check < MAX_PRESENCE_CHECKS; check++) {
        const playerIds = await this.game.findPlayerIds(code);
        if (!playerIds) return;
        const sockets = await findSocketsOf(this.server, playerIds);
        const online = new Set(sockets.map(userIdOf).filter((id) => id !== undefined));
        if (!(await this.game.syncPresence(code, online, goneForMs))) return;
      }
      this.logger.warn(
        `Presence of room ${code} still changing after ${MAX_PRESENCE_CHECKS} checks`,
      );
    } catch (error) {
      this.logger.error(`Could not check who is connected in room ${code}`, error);
    }
  }
}
