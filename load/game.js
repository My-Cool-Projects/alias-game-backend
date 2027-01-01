// The load test of the game (k6). How to run it and read it: load/README.md.
//
// One virtual user (VU) is one player: signs in, joins a room, opens a socket
// and plays until the time is up. 1000 players in 150 rooms by default.

import { sleep } from 'k6';
import exec from 'k6/execution';

import { createRoom, joinRoom, signIn } from './lib/api.js';
import { Player } from './lib/player.js';

const number = (name, fallback) => Number(__ENV[name] ?? fallback);

const BASE_URLS = (__ENV.BASE_URLS ?? 'http://localhost:3100').split(',');
const PLAYERS = number('PLAYERS', 1000);
const ROOMS = number('ROOMS', 150);
/** Players come one by one over this time: sign-ins are slow on purpose (scrypt). */
const RAMP_SECONDS = number('RAMP_SECONDS', 180);
/** Everybody plays for this time. */
const HOLD_SECONDS = number('HOLD_SECONDS', 300);

const MIN_ROOM = Math.floor(PLAYERS / ROOMS);
const MAX_ROOM = Math.ceil(PLAYERS / ROOMS);
if (MIN_ROOM < 4 || MAX_ROOM > 12) {
  throw new Error(`${PLAYERS} players in ${ROOMS} rooms: a room holds 4 to 12`);
}

export const options = {
  scenarios: {
    game: {
      // Every VU runs the default function once: one player, one visit.
      executor: 'per-vu-iterations',
      vus: PLAYERS,
      iterations: 1,
      maxDuration: `${RAMP_SECONDS + HOLD_SECONDS + 60}s`,
    },
  },
  setupTimeout: '5m',
  // The goals of the technical specification (C8). One broken: k6 exits with code 99.
  thresholds: {
    event_ack: ['p(95)<200'],
    // The same by event: which one is slow.
    'event_ack{event:chat:message}': ['p(95)<200'],
    'event_ack{event:room:sync}': ['p(95)<200'],
    'event_ack{event:round:start}': ['p(95)<200'],
    'event_ack{event:word:skip}': ['p(95)<200'],
    chat_delivery: ['p(95)<200'],
    reconnect_time: ['max<30000'],
    messages_lost: ['count==0'],
    unexpected_errors: ['count==0'],
    games_started: [`count>=${ROOMS}`],
    checks: ['rate==1'],
  },
  summaryTrendStats: ['med', 'p(95)', 'p(99)', 'max'],
};

/** Runs once before the players: the hosts' rooms. Its result goes to every VU. */
export function setup() {
  const codes = [];
  for (let room = 0; room < ROOMS; room++) {
    const token = signIn(BASE_URLS[0], room);
    if (!token) throw new Error('A host cannot sign in: is the database seeded (load/seed.js)?');
    codes.push(createRoom(BASE_URLS[0], token));
  }
  return { codes };
}

export default function ({ codes }) {
  const index = exec.scenario.iterationInTest; // 0, 1, 2...: each player's own
  const room = index % ROOMS;
  const seat = Math.floor(index / ROOMS); // the first one is the host
  const baseUrl = BASE_URLS[index % BASE_URLS.length];

  sleep((RAMP_SECONDS * index) / PLAYERS);

  const token = signIn(baseUrl, index);
  if (!token) return;
  if (seat > 0 && !joinRoom(baseUrl, token, codes[room])) return;

  new Player({
    baseUrls: BASE_URLS,
    index,
    token,
    code: codes[room],
    teamNo: (seat % 2) + 1,
    isHost: seat === 0,
    roomSize: Math.floor((PLAYERS - 1 - room) / ROOMS) + 1,
    endsAt: exec.scenario.startTime + (RAMP_SECONDS + HOLD_SECONDS) * 1000,
  }).play();
}
