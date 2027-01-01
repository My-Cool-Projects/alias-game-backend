import { check } from 'k6';
import { clearTimeout, setTimeout } from 'k6/timers';

import { signIn } from './api.js';
import { nicknameOf, numberOf, wordOf } from './data.js';
import { GameSocket } from './game-socket.js';
import { messageId, MessageLog } from './message-log.js';
import * as metrics from './metrics.js';

// Refusals of a correct client: someone else, or the clock, was faster.
const RACES = [
  'GAME_NOT_RUNNING',
  'GAME_PAUSED',
  'NOT_EXPLAINER',
  'NOT_YOUR_TURN',
  'ROOM_IN_GAME',
  'ROUND_NOT_ACTIVE',
  'ROUND_NOT_READY',
  'WORD_CHANGED',
];

const SKIP_CHANCE = 0.1;
const WRONG_ANSWER_CHANCE = 0.7;
const HINT_REPEAT_MS = 6_000;
/** Messages on their way when the play stops get this long to arrive. */
const DRAIN_MS = 5_000;
/** The last check of each player comes at a random moment of this time. */
const LAST_SYNC_SPREAD_MS = 10_000;

const between = (min, max) => min + Math.random() * (max - min);

/** One player with one socket: joins a team, explains, guesses, reconnects. */
export class Player {
  /** options: baseUrls, index, token, code, teamNo, isHost, roomSize, endsAt */
  constructor(options) {
    Object.assign(this, options);
    this.userId = null;
    this.room = null;
    this.game = null;
    this.word = null; // the word to explain: { number, wordNumber, text }
    this.target = null; // the word to guess, once a hint named it: { text }
    this.inTeam = false;
    this.skips = { round: 0, used: 0 };
    this.startedRound = 0;

    this.log = new MessageLog();
    this.pending = null; // a message with no acknowledgement yet
    this.sent = 0;

    this.timers = new Set();
    this.attempt = 0;
    this.lostAt = null; // when the connection went
    this.stopped = false; // plays no more
    this.synced = false; // got the history after the last message
    this.finished = false; // closes the connection itself
  }

  play() {
    this.connect();
    this.later(this.endsAt - Date.now(), () => this.stop());
  }

  // --- Connection ---

  connect() {
    // As a load balancer would: players spread over the servers, and a lost
    // connection goes to the next one.
    const baseUrl = this.baseUrls[(this.index + this.attempt) % this.baseUrls.length];
    this.socket = new GameSocket(baseUrl, this.token, {
      onReady: () => this.enter(),
      onEvent: (event, payload) => this.on(event, payload),
      onRefused: (code) => {
        // The access token lives 15 minutes, a long test may outlive it.
        if (code === 'UNAUTHORIZED') this.token = signIn(baseUrl, this.index) ?? this.token;
        else this.unexpected('connect', code);
      },
      onClose: () => this.reconnect(),
    });
  }

  reconnect() {
    if (this.finished) return;
    this.lostAt ??= Date.now();
    this.attempt += 1;
    // Socket.IO's own backoff: 1 to 5 seconds, +-50%, so 1000 clients do not come at once.
    const delay = Math.min(1_000 * 2 ** Math.min(this.attempt - 1, 3), 5_000);
    this.later(delay * between(0.5, 1.5), () => this.connect());
  }

  enter() {
    // A start that was never acknowledged is tried again.
    this.startedRound = 0;
    this.emit('room:sync', undefined, (ack) => {
      if (!ack.ok) return;
      if (this.lostAt !== null) {
        metrics.reconnectTime.add(Date.now() - this.lostAt);
        this.lostAt = null;
      }
      this.attempt = 0;
      // Sent again with the same clientId: the server takes it once.
      if (this.pending) this.sendPending();
    });
    if (!this.inTeam) {
      this.emit('team:join', { code: this.code, teamNo: this.teamNo }, (ack) => {
        this.inTeam = ack.ok;
      });
    }
  }

  emit(event, payload, onAck = () => {}) {
    if (!this.socket.ready) return;
    this.socket.emit(event, payload, (ack, duration) => {
      metrics.eventAck.add(duration, { event });
      if (!ack.ok && !RACES.includes(ack.code)) this.unexpected(event, ack.code);
      onAck(ack);
    });
  }

  unexpected(event, code) {
    metrics.unexpectedErrors.add(1, { event, code });
    console.error(`player ${this.index}, room ${this.code}: ${event} -> ${code}`);
  }

  // --- Events of the server ---

  on(event, payload) {
    switch (event) {
      case 'room:state':
        if (this.room && payload.version < this.room.version) return;
        this.room = payload;
        this.userId ??= payload.players.find((p) => p.nickname === nicknameOf(this.index))?.userId;
        this.startGame();
        return;
      case 'room:presence':
        for (const player of this.room?.players ?? []) {
          if (player.userId === payload.userId) player.online = payload.online;
        }
        this.startGame();
        return;
      case 'game:state':
        // Versions are the game's own: those of a new game start anew.
        if (payload.startedAt === this.game?.startedAt && payload.version < this.game.version) {
          return;
        }
        this.game = payload;
        this.startRound();
        return;
      case 'game:ended':
        if (this.isHost) metrics.gamesEnded.add(1, { reason: payload.reason });
        this.game = null;
        this.word = null;
        this.target = null;
        this.startedRound = 0;
        this.skips = { round: 0, used: 0 };
        return;
      case 'word:assigned':
        this.explain(payload);
        return;
      case 'word:guessed':
        if (payload.guessedBy === this.userId) metrics.wordsGuessed.add(1);
        if (payload.text === this.target?.text) this.target = null;
        return;
      case 'round:ended':
        this.word = null;
        this.target = null;
        return;
      case 'chat:message':
        this.read(payload, true);
        this.guess(payload);
        return;
      case 'chat:history':
        for (const message of payload.messages) this.read(message, false);
        return;
      case 'session:revoked':
        this.unexpected(event, 'SESSION_REVOKED');
    }
  }

  // --- The host starts a game, the explainer a round ---

  startGame() {
    const { room } = this;
    // room:presence may come before the first room:state.
    if (!room) return;
    const ready =
      room.status === 'lobby' &&
      room.players.length === this.roomSize &&
      room.players.every(({ online, teamNo }) => online && teamNo !== null);
    if (!this.isHost || !ready || this.starting) return;
    this.starting = true;
    this.later(between(1_000, 3_000), () => {
      this.starting = false;
      if (this.stopped || this.room.status !== 'lobby') return;
      this.emit('game:start', { code: this.code }, (ack) => {
        if (ack.ok) metrics.gamesStarted.add(1);
      });
    });
  }

  startRound() {
    const { status, round } = this.game;
    if (status !== 'active' || round?.status !== 'ready') return;
    if (round.explainerId !== this.userId || this.startedRound === round.number) return;
    this.startedRound = round.number;
    this.later(between(1_000, 2_000), () => {
      if (this.stopped) return;
      this.emit('round:start', { code: this.code }, (ack) => {
        // Refused, e.g. paused: the next game:state tries again.
        if (!ack.ok) this.startedRound = 0;
      });
    });
  }

  // --- A round ---

  get roundRuns() {
    return this.game?.status === 'active' && this.game.round?.status === 'active';
  }

  explain(word) {
    const held = this.word;
    if (held?.number === word.number && held.wordNumber > word.wordNumber) return;
    // The same word comes again after a reconnect or a pause: hint it anew.
    this.word = word;
    if (this.skips.round !== word.number) this.skips = { round: word.number, used: 0 };
    this.later(between(1_000, 2_000), () => this.hint(word));
  }

  hint(word) {
    if (this.stopped || this.word !== word || !this.roundRuns) return;
    if (this.skips.used < this.room.rules.skipLimit && Math.random() < SKIP_CHANCE) {
      this.skips.used += 1;
      this.emit('word:skip', { code: this.code, wordNumber: word.wordNumber });
      return;
    }
    this.say(`hint ${numberOf(word.text)}`);
    // Nobody guessed it, e.g. the guessers were reconnecting.
    this.later(HINT_REPEAT_MS, () => this.hint(word));
  }

  guess({ kind, text, userId }) {
    if (kind !== 'explanation' || userId === this.userId) return;
    if (this.game?.round?.teamNo !== this.teamNo) return;
    // A repeated hint is a new try: the last answer may not have been sent.
    const target = { text: wordOf(text.replace('hint ', '')) };
    this.target = target;
    const answer = (words) => {
      if (!this.stopped && this.target === target && this.roundRuns) this.say(words);
    };
    const first = between(1_000, 2_500);
    if (Math.random() < WRONG_ANSWER_CHANCE) {
      this.later(first, () => answer('a wrong answer'));
      this.later(first + between(1_500, 3_000), () => answer(target.text));
    } else {
      this.later(first, () => answer(target.text));
    }
  }

  // --- Chat ---

  /** One message at a time: its number is used up only when the server took it. */
  say(text) {
    if (this.pending) return;
    this.pending = { code: this.code, clientId: messageId(Date.now(), this.sent), text };
    this.sendPending();
  }

  sendPending() {
    const message = this.pending;
    this.emit('chat:message', message, (ack) => {
      // Sent twice around a reconnect, it is acknowledged twice: count it once.
      if (this.pending !== message) return;
      this.pending = null;
      if (!ack.ok) return;
      this.sent += 1;
      metrics.messagesSent.add(1);
    });
  }

  read(message, live) {
    const sentAt = this.log.add(message);
    if (sentAt === null) return;
    metrics.messagesReceived.add(1);
    // One that came in the history was missed while away: its delay is the connection's.
    if (live) metrics.chatDelivery.add(Date.now() - sentAt);
  }

  // --- The end ---

  /** Plays no more, lets the last messages arrive, then counts what is missing. */
  stop() {
    this.stopped = true;
    // The history shows a last message that was lost, which no later number would.
    // All players at the same moment would be a load of its own, which no game has.
    this.later(DRAIN_MS + between(0, LAST_SYNC_SPREAD_MS), () => {
      this.emit('room:sync', undefined, (ack) => {
        this.synced = ack.ok;
      });
    });
    // Together: who leaves earlier pauses the game of the others.
    this.later(DRAIN_MS + LAST_SYNC_SPREAD_MS + DRAIN_MS, () => this.finish());
  }

  finish() {
    this.finished = true;
    check(this.synced, { 'connected at the end': (value) => value });
    metrics.messagesLost.add(this.log.lost());
    // k6 ends the iteration when no timer and no socket is left.
    for (const timer of this.timers) clearTimeout(timer);
    this.socket.close();
  }

  later(ms, run) {
    const timer = setTimeout(
      () => {
        this.timers.delete(timer);
        run();
      },
      Math.max(ms, 1),
    );
    this.timers.add(timer);
  }
}
