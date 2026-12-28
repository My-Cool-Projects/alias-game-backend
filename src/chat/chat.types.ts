import type { MESSAGE_KINDS } from './chat.constants.js';

export type MessageKind = (typeof MESSAGE_KINDS)[number];

/** A message to store: who wrote what, where. */
export interface NewMessage {
  roomId: string;
  /** The round a hint or an answer was written in; null for a plain message. */
  round: { id: string; number: number } | null;
  userId: string;
  /** The sender's own id of the message. */
  clientId: string;
  kind: MessageKind;
  text: string;
}

/** `chat:message` (server to client): a message of the room, as its players see it. */
export interface ChatMessage {
  /** The room's code. */
  code: string;
  /** The server's id: messages of a room are in its order. */
  id: string;
  /** The sender's own id of the message, as they sent it. */
  clientId: string;
  userId: string;
  kind: MessageKind;
  text: string;
  /** The number of the round a hint or an answer was written in; null for a plain message. */
  number: number | null;
  createdAt: Date;
}
