import { check } from 'k6';
import http from 'k6/http';

import { emailOf, PASSWORD, THEME_CODE } from './data.js';

const JSON_HEADERS = { 'Content-Type': 'application/json' };

// `name` groups requests in the report: without it, every room code is a URL of its own.
const params = (token, name) => ({
  headers: { ...JSON_HEADERS, Authorization: `Bearer ${token}` },
  tags: { name },
});

/** The access token of a player, or null. */
export function signIn(baseUrl, index) {
  const response = http.post(
    `${baseUrl}/api/v1/auth/login`,
    JSON.stringify({ email: emailOf(index), password: PASSWORD }),
    { headers: JSON_HEADERS, tags: { name: 'login' } },
  );
  return check(response, { 'signed in': (r) => r.status === 200 })
    ? response.json('accessToken')
    : null;
}

/** Takes the player out of the room a run that was cut short left them in. */
function leaveOldRoom(baseUrl, token) {
  const response = http.get(`${baseUrl}/api/v1/me/room`, params(token, 'my room'));
  if (response.status !== 200) return;
  const code = response.json('code');
  http.post(`${baseUrl}/api/v1/rooms/${code}/leave`, null, params(token, 'leave'));
}

/** The code of a new room, which the player hosts. */
export function createRoom(baseUrl, token) {
  leaveOldRoom(baseUrl, token);
  const themes = http.get(`${baseUrl}/api/v1/themes?language=en`, params(token, 'themes'));
  const theme = themes.json().find(({ code }) => code === THEME_CODE);
  if (!theme) throw new Error('No words of the load test: run load/seed.js first');

  const room = http.post(
    `${baseUrl}/api/v1/rooms`,
    JSON.stringify({ language: 'en', themeId: theme.id, roundSeconds: 60, targetScore: 100 }),
    params(token, 'create room'),
  );
  if (room.status !== 201) throw new Error(`No room was created: ${room.status} ${room.body}`);
  return room.json('code');
}

export function joinRoom(baseUrl, token, code) {
  leaveOldRoom(baseUrl, token);
  const response = http.post(
    `${baseUrl}/api/v1/rooms/${code}/join`,
    null,
    params(token, 'join room'),
  );
  return check(response, { 'joined the room': (r) => r.status === 200 });
}
