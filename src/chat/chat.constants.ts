import { THROTTLE_KEY_PREFIX } from '../throttling/throttling.constants.js';

/**
 * What a chat message is (DB doc, section 6): a plain message (in the lobby,
 * or in a game while no round runs), the explainer's hint, or a guesser's
 * answer.
 */
export const MESSAGE_KINDS = ['lobby', 'explanation', 'answer'] as const;

/** The longest message: a hint or a plain one (game rules, section 6). */
export const MESSAGE_MAX_LENGTH = 1000;

/** Messages a player gets of the room's chat on room:sync and when they join (chat:history). */
export const CHAT_HISTORY_LIMIT = 50;

/** Messages a user may send in a window, on all their sockets (game rules, section 6). */
export const CHAT_RATE_LIMIT = { limit: 5, ttlMs: 5_000 } as const;
/** The Redis counter of a user's messages. */
export const chatRateKey = (userId: string) => `${THROTTLE_KEY_PREFIX}chat:${userId}`;

/** Values of `code` in chat error bodies (see chat.errors.ts). */
export const CHAT_ERROR_CODES = {
  rateLimited: 'CHAT_RATE_LIMITED',
} as const;
