import { Counter, Trend } from 'k6/metrics';

// A Trend keeps every value and answers with p(95), max...; `true`: it is a time in ms.
/** From an event to its acknowledgement; the tag `event` says which. */
export const eventAck = new Trend('event_ack', true);
/** From the sender's send to the arrival at each player: what people feel. */
export const chatDelivery = new Trend('chat_delivery', true);
/** From a lost connection to the room's state on a new one. */
export const reconnectTime = new Trend('reconnect_time', true);

export const messagesSent = new Counter('messages_sent');
export const messagesReceived = new Counter('messages_received');
export const messagesLost = new Counter('messages_lost');
export const gamesStarted = new Counter('games_started');
export const gamesEnded = new Counter('games_ended');
export const wordsGuessed = new Counter('words_guessed');
/** Refusals a correct client never gets; the tag `code` says which. */
export const unexpectedErrors = new Counter('unexpected_errors');
