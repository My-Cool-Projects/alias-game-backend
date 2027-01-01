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

import { ChatService } from '../chat/chat.service.js';
import type { ChatHistory } from '../chat/chat.types.js';
import { SharedRuns } from '../common/index.js';
import { RoomCodeParamDto } from '../rooms/dto/room-code-param.dto.js';
import { notInRoom } from '../rooms/rooms.errors.js';
import { RoomsService } from '../rooms/rooms.service.js';
import type { RoomChange, RoomView } from '../rooms/rooms.types.js';
import { PickTeamDto } from './dto/pick-team.dto.js';
import { RoomPlayerTargetDto } from './dto/room-player-target.dto.js';
import { RoomSettingsDto } from './dto/room-settings.dto.js';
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
import type { GameAck, GameState, RoomKicked, RoomPresence, RoomState } from './game.types.js';
import { requireUserId, userIdOf } from './socket-user.js';
import { findSocketsOf } from './user-sockets.js';

const OK: GameAck = { ok: true };

/**
 * The lobby on the game channel: players join and leave rooms, pick teams, the
 * host changes the settings, removes players and hands over the host rights,
 * and everyone gets the room's snapshot (`room:state`) and who is connected
 * (`room:presence`). The rules are RoomsService's; this gateway passes on
 * every change it reports, the REST ones included, to the sockets of the
 * room on every instance (Redis adapter).
 *
 * A socket follows its user: it is in the channel of the user's room
 * (`room:{code}`) from its connection, and joins or leaves it with the user.
 */
@WebSocketGateway({ namespace: GAME_NAMESPACE })
@UseFilters(GameAckFilter)
export class LobbyGateway
  implements OnGatewayInit<Namespace>, OnGatewayConnection<Socket>, OnModuleDestroy
{
  private readonly logger = new Logger(LobbyGateway.name);
  private changes: Subscription | undefined;
  /** What room:sync reads by room: the same for all its players, who ask together after a break. */
  private readonly roomStates = new SharedRuns<RoomState | null>();
  private readonly histories = new SharedRuns<ChatHistory>();
  private readonly gameStates = new SharedRuns<GameState | null>();

  @WebSocketServer()
  server!: Namespace;

  constructor(
    private readonly rooms: RoomsService,
    private readonly game: GameService,
    private readonly chat: ChatService,
  ) {}

  afterInit(): void {
    this.changes = this.rooms.changed$.subscribe((change) => void this.passOn(change));
  }

  onModuleDestroy(): void {
    this.changes?.unsubscribe();
  }

  /** Puts the socket in its user's room channel and tells the room the player is online. */
  async handleConnection(socket: Socket): Promise<void> {
    const userId = userIdOf(socket);
    if (!userId) return;
    // Before any await: the socket may go while the room is looked up.
    socket.on('disconnecting', () => {
      const code = roomCodeOf(socket.rooms);
      if (code) void this.announceOffline(userId, socket.id, code);
    });
    try {
      const code = await this.rooms.findCodeOfUser(userId);
      if (!code || !socket.connected) return;
      const channel = roomChannel(code);
      await socket.join(channel);
      // A leave committed between the lookup and the join missed this socket:
      // look again, as the handshake does for the session.
      if ((await this.rooms.findCodeOfUser(userId)) !== code) {
        await socket.leave(channel);
        return;
      }
      socket.to(channel).emit(SERVER_EVENTS.roomPresence, {
        userId,
        online: true,
      } satisfies RoomPresence);
    } catch (error) {
      this.logger.error(`Could not put a socket of user ${userId} in its room`, error);
    }
  }

  /** Adds the player to the room's lobby; the room then gets its snapshot. */
  @Can.Anyone()
  @SubscribeMessage(CLIENT_EVENTS.roomJoin)
  async join(
    @ConnectedSocket() socket: Socket,
    @MessageBody() { code }: RoomCodeParamDto,
  ): Promise<GameAck> {
    await this.rooms.join(requireUserId(socket), code);
    return OK;
  }

  /** Takes the player out of the room; the others get its snapshot. */
  @Can.Anyone()
  @SubscribeMessage(CLIENT_EVENTS.roomLeave)
  async leave(
    @ConnectedSocket() socket: Socket,
    @MessageBody() { code }: RoomCodeParamDto,
  ): Promise<GameAck> {
    await this.rooms.leave(requireUserId(socket), code);
    return OK;
  }

  /** Puts the player in a team of the room's lobby; the room then gets its snapshot. */
  @Can.Anyone()
  @SubscribeMessage(CLIENT_EVENTS.teamJoin)
  async pickTeam(
    @ConnectedSocket() socket: Socket,
    @MessageBody() { code, teamNo }: PickTeamDto,
  ): Promise<GameAck> {
    await this.rooms.pickTeam(requireUserId(socket), code, teamNo);
    return OK;
  }

  /** The host changes the room's settings; the room then gets its snapshot. */
  @Can.Anyone()
  @SubscribeMessage(CLIENT_EVENTS.roomSettings)
  async changeSettings(
    @ConnectedSocket() socket: Socket,
    @MessageBody() { code, ...changes }: RoomSettingsDto,
  ): Promise<GameAck> {
    await this.rooms.changeSettings(requireUserId(socket), code, changes);
    return OK;
  }

  /** The host removes a player, who gets `room:kicked`; the others get the snapshot. */
  @Can.Anyone()
  @SubscribeMessage(CLIENT_EVENTS.roomKick)
  async kick(
    @ConnectedSocket() socket: Socket,
    @MessageBody() { code, userId }: RoomPlayerTargetDto,
  ): Promise<GameAck> {
    await this.rooms.kick(requireUserId(socket), code, userId);
    return OK;
  }

  /** The host hands the host rights to another player; the room then gets its snapshot. */
  @Can.Anyone()
  @SubscribeMessage(CLIENT_EVENTS.roomHost)
  async passHost(
    @ConnectedSocket() socket: Socket,
    @MessageBody() { code, userId }: RoomPlayerTargetDto,
  ): Promise<GameAck> {
    await this.rooms.passHost(requireUserId(socket), code, userId);
    return OK;
  }

  /**
   * Sends this socket the snapshot of the user's room, e.g. after a reconnect,
   * the room's chat history, and the snapshot of its game while one runs;
   * the explainer also gets their word.
   */
  @Can.Anyone()
  @SubscribeMessage(CLIENT_EVENTS.roomSync)
  async sync(@ConnectedSocket() socket: Socket): Promise<GameAck> {
    const userId = requireUserId(socket);
    const code = await this.rooms.findCodeOfUser(userId);
    if (!code) throw notInRoom();
    // Also when the user joined while this socket was connecting. Before the
    // snapshots are read: a change after that reaches the socket by itself.
    await socket.join(roomChannel(code));
    // Each is sent as soon as it is read: a newer event may be on its way.
    const room = await this.roomStates.run(code, () => this.findState(code));
    if (!room?.players.some((player) => player.userId === userId)) {
      // Left meanwhile.
      await socket.leave(roomChannel(code));
      throw notInRoom();
    }
    socket.emit(SERVER_EVENTS.roomState, room);
    socket.emit(
      SERVER_EVENTS.chatHistory,
      await this.histories.run(code, () => this.chat.findHistory(code)),
    );
    const game = await this.gameStates.run(code, () => this.game.findState(code));
    if (game) {
      socket.emit(SERVER_EVENTS.gameState, game);
      if (game.round?.explainerId === userId) {
        const word = await this.game.findWordFor(userId, code);
        if (word) socket.emit(SERVER_EVENTS.wordAssigned, word);
      }
    }
    return OK;
  }

  /**
   * The sockets of who joined or left follow them, a removed player hearing
   * why; the room, unless it closed, gets its new snapshot, and who joined
   * the room's chat history.
   *
   * Who joined may get a message both in the history and as chat:message,
   * or one sent before their sockets are in the channel only in the history
   * of a later room:sync: clients keep messages by id.
   *
   * The Redis adapter makes sockets join or leave a room on a later turn, on
   * every instance this one included, and broadcasts on another Redis
   * channel: the snapshot may go out first. So it goes to the user room of
   * who joined as well, and not to that of who left.
   */
  private async passOn({ code, joined, left, kicked, closed }: RoomChange): Promise<void> {
    const channel = roomChannel(code);
    if (joined) this.server.in(userRoom(joined)).socketsJoin(channel);
    if (left) {
      if (kicked) {
        this.server
          .to(userRoom(left))
          .emit(SERVER_EVENTS.roomKicked, { code } satisfies RoomKicked);
      }
      this.server.in(userRoom(left)).socketsLeave(channel);
    }
    if (closed) return;
    try {
      const room = await this.rooms.get(code);
      let to = this.server.to(joined ? [channel, userRoom(joined)] : channel);
      if (left) to = to.except(userRoom(left));
      to.emit(SERVER_EVENTS.roomState, await this.stateOf(room));
    } catch (error) {
      // Closed meanwhile: its last player is gone, nobody waits for a snapshot.
      this.logger.debug(`No snapshot of room ${code} sent: ${String(error)}`);
      return;
    }
    if (joined) await this.sendHistory(joined, code);
  }

  /** The room's chat history, to the sockets of a player who joined it. */
  private async sendHistory(userId: string, code: string): Promise<void> {
    try {
      const history = await this.chat.findHistory(code);
      this.server.to(userRoom(userId)).emit(SERVER_EVENTS.chatHistory, history);
    } catch (error) {
      this.logger.error(`Could not send the chat history of room ${code}`, error);
    }
  }

  /** The state of the open room with this code, or null. */
  private async findState(code: string): Promise<RoomState | null> {
    const room = await this.rooms.find(code);
    return room && (await this.stateOf(room));
  }

  /** The room with who of its players has a socket connected, on any instance. */
  private async stateOf(room: RoomView): Promise<RoomState> {
    const sockets = await findSocketsOf(
      this.server,
      room.players.map((player) => player.userId),
    );
    const online = new Set(sockets.map(userIdOf));
    return {
      ...room,
      players: room.players.map((player) => ({ ...player, online: online.has(player.userId) })),
    };
  }

  /** Tells the room the player is offline when their last socket went. */
  private async announceOffline(userId: string, socketId: string, code: string): Promise<void> {
    try {
      const sockets = await findSocketsOf(this.server, [userId]);
      if (sockets.some((socket) => socket.id !== socketId)) return;
      this.server.to(roomChannel(code)).emit(SERVER_EVENTS.roomPresence, {
        userId,
        online: false,
      } satisfies RoomPresence);
    } catch (error) {
      this.logger.error(`Could not tell room ${code} that user ${userId} is offline`, error);
    }
  }
}
