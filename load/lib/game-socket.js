// A Socket.IO client for k6, which speaks plain WebSocket only. A frame is
// text: the Engine.IO type, the Socket.IO type, the namespace, the id of the
// acknowledgement, JSON.
//
//   <- 0{"sid":...}                     the transport is open
//   -> 40/v1/game,{"token":...}         connect to the namespace
//   <- 40/v1/game,{"sid":...}           connected (44: refused)
//   -> 42/v1/game,7["room:sync"]        an event that wants acknowledgement 7
//   <- 43/v1/game,7[{"ok":true}]        acknowledgement 7
//   <- 42/v1/game,["game:state",{...}]  an event of the server
//   <- 2   -> 3                         heartbeat: no answer, and the server closes

import { WebSocket } from 'k6/websockets';

const NAMESPACE = '/v1/game';
const PROTOCOL_VERSION = 1;

export class GameSocket {
  /**
   * handlers: onReady(), onEvent(name, payload), onRefused(code), and
   * onClose(), called once however the connection ended.
   */
  constructor(baseUrl, token, handlers) {
    this.handlers = handlers;
    this.token = token;
    this.acks = new Map();
    this.nextAckId = 0;
    this.ready = false;
    this.closed = false;

    this.ws = new WebSocket(
      `${baseUrl.replace(/^http/, 'ws')}/socket.io/?EIO=4&transport=websocket`,
      null,
      { tags: { name: 'game socket' } },
    );
    this.ws.onmessage = (message) => this.receive(message.data);
    this.ws.onclose = () => this.end();
    // A server that is down: an error, and not always a close.
    this.ws.onerror = () => this.end();
  }

  /** onAck(ack, milliseconds): never called if the connection ends first. */
  emit(event, payload, onAck) {
    const id = this.nextAckId++;
    this.acks.set(id, { onAck, sentAt: Date.now() });
    const args = payload === undefined ? [event] : [event, payload];
    this.ws.send(`42${NAMESPACE},${id}${JSON.stringify(args)}`);
  }

  close() {
    this.ws.close();
  }

  receive(frame) {
    if (this.closed) return;
    if (frame === '2') {
      this.ws.send('3');
      return;
    }
    if (frame[0] === '0') {
      const auth = { token: this.token, protocolVersion: PROTOCOL_VERSION, clientVersion: 'k6' };
      this.ws.send(`40${NAMESPACE},${JSON.stringify(auth)}`);
      return;
    }

    const [, type, id, body] = /^4(\d)\/v1\/game,(\d*)(.*)$/s.exec(frame) ?? [];
    if (type === '0') {
      this.ready = true;
      this.handlers.onReady();
    } else if (type === '1') {
      this.close();
    } else if (type === '2') {
      const [event, payload] = JSON.parse(body);
      this.handlers.onEvent(event, payload);
    } else if (type === '3') {
      const waiting = this.acks.get(Number(id));
      this.acks.delete(Number(id));
      waiting?.onAck(JSON.parse(body)[0], Date.now() - waiting.sentAt);
    } else if (type === '4') {
      this.handlers.onRefused(JSON.parse(body).data?.code ?? 'CONNECT_ERROR');
      this.close();
    }
  }

  end() {
    if (this.closed) return;
    this.closed = true;
    this.ready = false;
    this.handlers.onClose();
  }
}
