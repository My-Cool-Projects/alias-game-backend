import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import type { Redis } from 'ioredis';
import type { EntityManager } from 'typeorm';

import type { AppConfig } from '../config/config.types.js';
import { REDIS_CLIENT } from '../redis/redis.module.js';
import { hitWindow } from '../throttling/fixed-window.js';
import { CHAT_HISTORY_LIMIT, CHAT_RATE_LIMIT, chatRateKey } from './chat.constants.js';
import { chatRateLimited } from './chat.errors.js';
import { ChatRepository } from './chat.repository.js';
import type { ChatHistory, ChatMessage, NewMessage } from './chat.types.js';

/**
 * The chat's storage and its rate limit. Who may write what in a room is the
 * game's rule (GameService.say); messages reach the room through the game
 * channel.
 */
@Injectable()
export class ChatService {
  private readonly limited: boolean;

  constructor(
    private readonly messages: ChatRepository,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    @Inject(ConfigService) config: AppConfig,
  ) {
    this.limited = config.get('THROTTLE_ENABLED', { infer: true });
  }

  /**
   * Counts a message of the user, on any instance: over CHAT_RATE_LIMIT in
   * the window, CHAT_RATE_LIMITED until it ends. Off with THROTTLE_ENABLED.
   */
  async limit(userId: string): Promise<void> {
    if (!this.limited) return;
    const { hits, msToReset } = await hitWindow(
      this.redis,
      chatRateKey(userId),
      CHAT_RATE_LIMIT.ttlMs,
    );
    if (hits > CHAT_RATE_LIMIT.limit) throw chatRateLimited(msToReset);
  }

  /**
   * The room's latest CHAT_HISTORY_LIMIT messages, oldest first: of its
   * running game, or in the lobby since its last game ended. Older games'
   * chats are kept, but nobody reads them (security rules).
   */
  async findHistory(code: string): Promise<ChatHistory> {
    const rows = await this.messages.findLatest(code, CHAT_HISTORY_LIMIT);
    return {
      code,
      messages: rows.reverse().map((row) => ({
        code,
        id: row.id,
        clientId: row.clientId,
        userId: row.userId,
        kind: row.kind,
        text: row.body,
        number: row.number,
        createdAt: row.createdAt,
      })),
    };
  }

  /** The id of the room with this code, if the user is one of its players. */
  async findRoomIdOfPlayer(userId: string, code: string): Promise<string | null> {
    return await this.messages.findRoomIdOfPlayer(userId, code);
  }

  /**
   * Stores a message of the room with this code, in the caller's transaction;
   * null when the user sent it before (the same clientId), so it is not
   * delivered again.
   */
  async post(
    manager: EntityManager,
    code: string,
    message: NewMessage,
  ): Promise<ChatMessage | null> {
    const stored = await this.messages.insert(manager, message);
    if (!stored) return null;
    return {
      code,
      id: stored.id,
      clientId: message.clientId,
      userId: message.userId,
      kind: message.kind,
      text: message.text,
      number: message.round?.number ?? null,
      createdAt: stored.createdAt,
    };
  }
}
