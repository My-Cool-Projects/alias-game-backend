// Finds lost chat messages without asking the server. The clientId of a
// message is made by its sender and delivered to every player, so it carries
// the time it was sent and its number among the sender's messages:
//
//   0193e0c1-5a2b-7xxx-8xxx-00000000002a
//   |--- time ---|           |- number -|
//
// A number that is missing among the received ones is a lost message.

const hex = (value, length) => value.toString(16).padStart(length, '0');
const random = () => hex(Math.floor(Math.random() * 0x1000), 3);

export function messageId(sentAt, number) {
  const time = hex(sentAt, 12);
  return `${time.slice(0, 8)}-${time.slice(8)}-7${random()}-8${random()}-${hex(number, 12)}`;
}

export class MessageLog {
  constructor() {
    this.numbers = new Map(); // userId -> the numbers of their messages
  }

  /** The time the message was sent, or null if it is here already. */
  add({ userId, clientId }) {
    if (!this.numbers.has(userId)) this.numbers.set(userId, new Set());
    const numbers = this.numbers.get(userId);
    const number = parseInt(clientId.slice(24), 16);
    if (numbers.has(number)) return null;
    numbers.add(number);
    return parseInt(clientId.slice(0, 8) + clientId.slice(9, 13), 16);
  }

  /** Messages before the last one of each sender that never came. */
  lost() {
    let lost = 0;
    for (const numbers of this.numbers.values()) lost += Math.max(...numbers) + 1 - numbers.size;
    return lost;
  }
}
