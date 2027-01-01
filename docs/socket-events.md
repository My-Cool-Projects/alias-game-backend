# Game socket events

The contract of the real-time game channel. REST endpoints are described by
the OpenAPI document (Swagger UI at `/api/docs`); this file describes the
socket. The backend is the source of truth: a change to an event changes this
file in the same pull request.

## Connection

- Socket.IO 4, namespace `/v1/game`, WebSocket transport only (no long
  polling).
- A browser connects only from an origin in `CORS_ORIGINS`; other origins are
  refused at the handshake.
- Only signed-in users connect: `auth.token` is the access token from
  `POST /api/v1/auth/login` or `POST /api/v1/auth/refresh`, without `Bearer `.
- `auth.protocolVersion` is the version of this contract the client speaks,
  an integer (see Protocol version). `auth.clientVersion` is optional, a
  string such as `web 1.4.0`, only logged (the first 64 characters).
- Messages are at most 16 KiB.
- A user has at most 10 sockets open at once, and sends at most 100 events in
  10 seconds on all of them (see Rate limit).

```ts
const socket = io(`${API_URL}/v1/game`, {
  transports: ['websocket'],
  auth: { token, protocolVersion: 1, clientVersion: 'web 1.4.0' },
});
```

### Protocol version

The protocol is versioned on its own, apart from the REST `/v1`. This server
speaks protocol **1** and serves clients from protocol **1** on. The version
goes up when an event changes in a way older clients cannot handle; the
server then keeps serving the previous version for at least one frontend
release, as the release process requires, before raising the minimum. The
protocol is checked first: an outdated client is told to update before its
token is looked at.

### Handshake errors

A refused handshake fires `connect_error` on the client:

| `error.message`        | `error.data`                                    | Meaning                                                                                              | The client                                                                                                                                            |
| ---------------------- | ----------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `UNAUTHORIZED`         | `{ code: 'UNAUTHORIZED' }`                      | No token, or it is invalid or expired, its session ended or was replaced, or the account is blocked. | Refreshes the access token (`POST /api/v1/auth/refresh`), sets `socket.auth.token` and connects again. If the refresh fails, the user signs in again. |
| `UPDATE_REQUIRED`      | `{ code, minProtocolVersion, protocolVersion }` | No `protocolVersion`, not an integer, or older than `minProtocolVersion`.                            | Does not reconnect: shows "update the app" and reloads, between rounds rather than during one.                                                        |
| `UNSUPPORTED_PROTOCOL` | `{ code, minProtocolVersion, protocolVersion }` | Newer than the server's `protocolVersion` (a client released before the server).                     | Retries later with backoff; a server of its version is being deployed.                                                                                |
| `TOO_MANY_CONNECTIONS` | `{ code: 'TOO_MANY_CONNECTIONS' }`              | The user has 10 sockets open already, on all instances.                                              | Retries later with backoff: a place is free once another tab closes, or within a minute after a server crashed.                                       |

A refused origin or transport also ends in `connect_error`, with Socket.IO's
own message.

### Session of a socket

The token is checked once, at the handshake. The socket then belongs to the
session the token was issued for (its `sid`), and every event is checked
against that session, not against the token: the access token expires after
15 minutes, the socket stays open.

When the session ends, the server closes its sockets on every instance (see
`session:revoked`). An event that arrives meanwhile is refused (see Acknowledgements and errors).

## Acknowledgements and errors

Every client-to-server event is answered in its acknowledgement (the last
argument of `socket.emit`):

```ts
type GameAck = { ok: true } | { ok: false; code: string; details?: unknown };

socket.emit('team:join', { code: 'K7P2QX9M', teamNo: 1 }, (ack: GameAck) => {
  if (!ack.ok) showError(ack.code);
});
```

`code` is the one REST answers for the same refusal (see the OpenAPI
document), so the frontend translates both the same way. `details` comes
with `VALIDATION_FAILED`: `[{ field, code }]`, as in REST, and with
`CHAT_RATE_LIMITED` and `TOO_MANY_REQUESTS`: `{ retryAfterMs }`. Codes every event
can get:

| `code`                              | Meaning                                                                                         |
| ----------------------------------- | ----------------------------------------------------------------------------------------------- |
| `VALIDATION_FAILED`                 | The payload breaks the event's rules; an unknown field is `PROPERTY_NOT_ALLOWED`.               |
| `SESSION_ENDED`, `SESSION_REPLACED` | The socket's session ended; `session:revoked` and a disconnect follow.                          |
| `MISSING_CREDENTIALS`               | The account can no longer sign in (blocked or deleted): close the socket and sign the user out. |
| `TOO_MANY_REQUESTS`                 | The user sent too many events (see Rate limit).                                                 |
| `INTERNAL_ERROR`                    | The server failed; nothing of the error is sent. The client may retry.                          |

An event sent without an acknowledgement gets its refusal as an `exception`
event with the same body; an accepted one gets nothing.

### Rate limit

100 events per 10 seconds per user, on all their sockets and instances, of any
kind and refused ones included. Every further one in the window is refused with
`TOO_MANY_REQUESTS` and `details: { retryAfterMs }`, the time until the window
ends, and changes nothing. The socket stays open. `chat:message` counts here
too, and has a stricter limit of its own.

## Server to client

### `room:state`

The room's lobby as its players see it. A player's sockets get it when the
lobby changes (a player creates the room, joins, leaves or is removed, picks
a team, the host or the settings change),
whether the change came over the socket or REST, and on `room:sync`.

```ts
{
  code: string; // 'K7P2QX9M'
  language: 'en' | 'ru' | 'uk';
  theme: {
    id: number;
    code: string;
    titles: {
      en: string;
      ru: string;
      uk: string;
    }
  }
  roundSeconds: 30 | 60 | 90;
  targetScore: number;
  rules: {
    schemaVersion: 1;
    guessPoints: number;
    skipPenalty: number;
    violationPenalty: number;
    skipLimit: number;
    streakLength: number;
    streakBonus: number;
  }
  status: 'lobby' | 'playing';
  hostId: string;
  createdAt: string; // ISO 8601
  version: number;
  players: {
    // in the order they joined; the first becomes host when the host leaves
    userId: string;
    nickname: string;
    teamNo: 1 | 2 | null; // null until the player picks a team
    joinedAt: string;
    online: boolean; // has a socket connected
  }
  [];
}
```

The same fields as `GET /api/v1/rooms/{code}`, plus `online`. `version` goes
up by one with every lobby change and is the same number REST answers.
Snapshots can arrive out of order (several server instances): **keep a
snapshot only if its `version` is higher than the one held**, and send
`room:sync` when unsure (after a reconnect). Presence changes do not change
`version` (see `room:presence`).

### `room:presence`

A player of the room came online (their first socket connected) or went
offline (their last socket closed). No `version`: set the player's `online`
flag, then a later `room:state` replaces it.

```ts
{
  userId: string;
  online: boolean;
}
```

### `room:kicked`

The host removed the user from the room. The user's sockets leave the room
right after and get no more of its events; the other players get
`room:state`. The user may join the room again.

```ts
{
  code: string;
}
```

### `game:state`

The running game of the room, as its players see it: never the word. The
room's sockets get it after every change of the game (from `game:start` on),
and a player's socket on `room:sync` while a game runs. When the game ends,
`game:ended` comes in its place: a finished game has no `game:state`.

```ts
{
  code: string; // the room's
  version: number;
  status: 'active' | 'paused' | 'finished' | 'aborted';
  pausedUntil: string | null; // a paused game ends without a winner then; null unless paused
  winnerTeam: 1 | 2 | null; // null while the game runs, and in a draw
  startedAt: string; // ISO 8601
  finishedAt: string | null;
  teams: { teamNo: 1 | 2; score: number }[];
  players: {
    // as the game started; nicknames are in room:state
    userId: string;
    teamNo: 1 | 2;
    left: boolean;
  }[];
  round: {
    // the open round; null when none is open
    number: number; // 1, 2, ...
    teamNo: 1 | 2; // whose turn it is: the explainer's team
    explainerId: string;
    status: 'ready' | 'active' | 'paused';
    startedAt: string | null; // null while ready: the explainer has not started it
    endsAt: string | null; // the server's deadline; null while ready or paused
    remainingMs: number | null; // time left of a paused round
    explainerAwayUntil: string | null; // the explainer has no socket: the round ends then unless they come back
    skipsUsed: number;
    guessedWords: { text: string; guessedBy: string }[]; // of this round, in order; guessedBy: userId
  } | null;
  serverTime: string; // the server's clock when the snapshot was made
}
```

`version` is the game's own, apart from `room:state`'s: it goes up with every
change of the game. **Keep a snapshot only if its `version` is higher than the
one held.** A round is `ready` from its start until its explainer starts it.
Count a timer down from `endsAt` against `serverTime`, not the client's clock.
`guessedWords` has what `word:guessed` told so far in this round, for a client
that reloaded or missed it. The two may overlap: keep each `text` once, a word
is guessed once in a game. Skipped words are not told: they are in the deck.
`left`: the player left the room during the game; they may `room:join` back
into their team while it runs.

#### Pauses and absences

The server watches who of the game's players has a socket connected, on any
instance (game rules, section 13). Every change below comes as `game:state`:

- **A team has fewer than two connected players** (gone, or left the room):
  the game is `paused` for 3 minutes, until `pausedUntil`. An active round is
  `paused` too, keeping the time it had left in `remainingMs`; nobody plays
  meanwhile (`ROUND_NOT_ACTIVE`, `GAME_PAUSED`), but every player writes
  plain messages in the chat. When both teams have two
  connected players again, the game is `active` and its round runs again
  with that time: a new `endsAt`, and the explainer gets `word:assigned`
  again. When the pause runs out, the game ends without a winner
  (`game:ended`, reason `abandoned`).
- **The explainer of the open round has no socket** while the game runs (a
  team of three or more): the round's time keeps running, and the explainer
  has 20 seconds, until `round.explainerAwayUntil`, to come back. Back in
  time, nothing else changes; otherwise the round ends (`round:ended`, reason
  `explainerGone`), its points kept, and the other team's round is `ready`.
  An explainer who leaves the room ends the round at once.
- A pause holds every clock but its own: while the game is paused, an absent
  explainer's 20 seconds do not run, and start again if they are still away
  when the game runs again.

#### Server restarts

While other instances run, a restarting one changes nothing in a game: its
sockets get `server:restarting` and reconnect to another instance. When every
instance was down, the first one to start makes up for the downtime:

- up to 10 seconds: nothing changes;
- over 10 seconds: every deadline of a running game still ahead when the
  downtime began (`round.endsAt`, `pausedUntil`, `round.explainerAwayUntil`)
  moves forward by the downtime, and the room gets `game:state`;
- over 10 minutes: every running game ends without a winner (`game:ended`,
  reason `interrupted`).

Players come back one by one after a restart, so a game is usually `paused`
until both teams have two connected players again; its round keeps its time.

An instance that crashes (or stops while its clients do not reconnect) is
noticed by the others within about 8 seconds: they then check who is
connected in every running game, which may pause a game as above. An
explainer whose socket was on that instance gets their 20 seconds from the
moment it went, not from the moment it was noticed, so
`round.explainerAwayUntil` may be less than 20 seconds ahead.

### `round:started`

The explainer started the round. Every player of the room gets it, then
`game:state`.

```ts
{
  code: string;
  number: number;
  teamNo: 1 | 2;
  explainerId: string;
  startedAt: string; // ISO 8601, the server's clock
  endsAt: string; // the deadline: answers after it are refused
  serverTime: string;
}
```

The round lasts the room's `roundSeconds`. Count the timer down from `endsAt`
against `serverTime`, not the client's clock.

### `word:assigned`

The word to explain. Only the explainer's sockets get it: when the round
starts, when the next word comes up (after a guess or a skip), and on
`room:sync` while they explain.
Keep it in memory only.

```ts
{
  code: string;
  number: number; // the round it belongs to: drop a word of an older round
  wordNumber: number; // 1, 2, ... in the round: drop an older word; name it in word:skip
  text: string;
}
```

### `round:ended`

The round's time ran out, or the round was cut short because its explainer
left or did not come back in time. Every player of the room gets the summary, then
`game:state` with the other team's next round already `ready`, its explainer
picked. There is no summary phase on the server: show the summary until the
next explainer starts.

```ts
{
  code: string;
  number: number;
  reason: 'timeUp' | 'explainerGone';
  teamNo: 1 | 2;
  explainerId: string;
  words: {
    // in the order they were shown
    text: string;
    result: 'guessed' | 'skipped' | 'expired'; // expired: on the screen when the round ended
  }
  [];
  points: number; // the change of the team's score in the round
}
```

A word that was not guessed goes back to the deck and may come up again, in
the same round too once the other words are out: a word shown twice is listed
twice.
`round:ended` also comes when the game ends mid-round because no word is
left (see `game:ended`).

### `word:guessed`

A guesser named the word; the guessed word never comes back in this game.
Every player of the room gets the answer as `chat:message` first, then this,
then `score:updated`, and the explainer the next `word:assigned`.

```ts
{
  code: string;
  number: number; // the round
  text: string;
  guessedBy: string; // userId
}
```

### `word:skipped`

The explainer skipped the word. It does not say which: the word goes back to
the end of the deck. Then `score:updated`, and the explainer's next
`word:assigned`.

```ts
{
  code: string;
  number: number;
  skipsUsed: number; // in this round, of the room's skipLimit
}
```

### `score:updated`

The teams' scores after a guess or a skip. A score never falls below 0.

```ts
{
  code: string;
  teams: {
    teamNo: 1 | 2;
    score: number;
  }
  [];
}
```

### `game:ended`

The game ended, and the room is back in its lobby with the same players and
teams: every player gets `room:state` with `status: 'lobby'`, and no more
`game:state`. The host may start a new game, which gets every word again.

```ts
{
  code: string;
  reason: 'score' | 'noWords' | 'abandoned' | 'interrupted';
  winnerTeam: 1 | 2 | null; // null: a draw, abandoned or interrupted
  teams: {
    teamNo: 1 | 2;
    score: number;
  }
  [];
}
```

- `score`: after a round, when both teams played as many rounds and a team
  has reached the target score with the scores apart. On a tie the teams play
  another full circle.
- `noWords`: at once, mid-round, when the last word was guessed or skipped;
  `round:ended` comes first. Equal scores are a draw.
- `abandoned`: a pause ran out with a team still short of two connected
  players, or the last player left the room. No winner; the game does not
  count. A room its last player left stays closed.
- `interrupted`: the server was down for over 10 minutes. No winner; the game
  does not count.

### `chat:message`

A message of the room's chat, to every player of the room, in the order the
server stored them (`id` goes up). The sender gets it too: `clientId` is the
one they sent, to match it with the message they show already. A message
changes nothing in the game, so no `game:state` follows it, except a right
answer (`word:guessed` follows it). Messages are delivered as written: hints
are not checked yet and no word is masked.

```ts
{
  code: string;
  id: string; // the server's id, a number in a string
  clientId: string; // the sender's own id of the message
  userId: string; // the sender
  kind: 'lobby' | 'explanation' | 'answer'; // a plain message, a hint, an answer
  text: string; // trimmed
  number: number | null; // the round of a hint or an answer
  createdAt: string; // ISO 8601, the server's clock
}
```

### `chat:history`

The room's latest 50 messages, oldest first: to the socket that sent
`room:sync`, and to every socket of a player who creates the room or joins it
(over the socket or REST, also back in a running game). While a game runs, only
messages written since it started; in the lobby, only those since the
room's last game ended (a room that played none: all). Older games' chats
are kept, but nobody reads them.

```ts
{
  code: string;
  messages: ChatMessage[]; // as in chat:message, oldest first
}
```

Around a join or a sync, a message may come both in the history and as
`chat:message`, and a `chat:message` may come before the history that lacks
it: merge the two by `id` (keep each id once, in the order of `id`), never
replace one with the other.

### `server:restarting`

The instance the socket is connected to is stopping (a deploy). The server
then closes the socket's transport (reason `transport close` on the client),
so the client reconnects by itself, to another instance, with its jittered
backoff, and sends `room:sync`.

```ts
{
}
```

### `server:maintenance`

The maintenance mode went on or off, on every socket of every instance. A
socket that connects while it is on gets `{ enabled: true }` too; while it is
off a new socket gets nothing, so a client that has not seen the event counts
the mode as off.

```ts
{
  enabled: boolean;
}
```

While it is on, `game:start` is refused with `MAINTENANCE_MODE`, and so is
`POST /rooms` (HTTP 503). The rest goes on: lobbies stay open (joining,
teams, settings, the chat) and running games finish, so the client shows a
warning (its text is the frontend's, in the interface language) rather than
stopping the player. `{ enabled: false }`: the warning goes, rooms and games
start again. The same event may come twice (an administrator repeats the
command): it says what the mode is, not that it changed.

### `session:revoked`

The socket's session ended; the server disconnects the socket right after
(reason `io server disconnect` on the client, which then does not reconnect
by itself).

```ts
{
  code: 'SESSION_REPLACED' | 'SESSION_ENDED';
}
```

| `code`             | When                                                                            | The client                                                        |
| ------------------ | ------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| `SESSION_REPLACED` | The account signed in on another device or browser.                             | Tells the user, and does not reconnect: the session is over here. |
| `SESSION_ENDED`    | The session signed out, or every session of the account ended (password reset). | Signs the user out.                                               |

During a game, a sign-in on another device counts as the player's absence
until the new device connects; there is no pause of its own for it. An
explainer has 20 seconds, while the round runs on (a team of two pauses, as
for any team below two connected players). The new device gets the room's
events from its connection; `room:sync` gives it `game:state`, and the
explainer the word on the screen (which also comes as `word:assigned` when
a paused game runs on). The round's deadline and the score do not change.

## Client to server

Who may send them: any signed-in user, the host events only the room's host;
the server checks the room and its players itself. A socket is in its user's room from its connection: it gets
that room's `room:state` and `room:presence` without asking, and follows the
user into and out of rooms, also those created, joined or left over REST.

### `room:join`

Joins the room's lobby; the same as `POST /api/v1/rooms/{code}/join`. Sent
again by a player of the room, it changes nothing.

```ts
{
  code: string;
} // case is ignored
```

On success the room, the new player's sockets included, gets `room:state`;
the new player's sockets then get `chat:history`. The same happens when the
user joins over REST.

| `code`            | When                                                                                   |
| ----------------- | -------------------------------------------------------------------------------------- |
| `ROOM_NOT_FOUND`  | No open room has this code.                                                            |
| `ALREADY_IN_ROOM` | The user is in another room: leave it first.                                           |
| `ROOM_IN_GAME`    | A game is running that the user does not play (its players come back by reconnecting). |
| `ROOM_FULL`       | The room has 12 players.                                                               |

While a game runs, a player of it who left the room may join again: they
are back in their team (`left: false` in `game:state`).

### `room:leave`

Leaves the room; the same as `POST /api/v1/rooms/{code}/leave`. The host
passes to the player who joined first; the room closes when its last player
leaves. During a game the player is `left` in `game:state` and may join
again while it runs; see Pauses and absences under `game:state`.

```ts
{
  code: string;
}
```

The other players get `room:state`; the one who left gets none.

| `code`           | When                                   |
| ---------------- | -------------------------------------- |
| `ROOM_NOT_FOUND` | No open room has this code.            |
| `NOT_IN_ROOM`    | The user is not a player of this room. |

### `team:join`

Puts the player in a team, in the lobby only. Players switch teams by
sending it again; their own team again changes nothing. A team holds 6
players; teams may differ in size.

```ts
{
  code: string;
  teamNo: 1 | 2;
}
```

On a change the room gets `room:state`.

| `code`              | When                                                      |
| ------------------- | --------------------------------------------------------- |
| `ROOM_NOT_FOUND`    | No open room has this code.                               |
| `NOT_IN_ROOM`       | The user is not a player of this room.                    |
| `ROOM_IN_GAME`      | A game is running: teams are fixed.                       |
| `TEAM_FULL`         | The team has 6 players.                                   |
| `VALIDATION_FAILED` | `teamNo` is not 1 or 2: `details` code `INVALID_TEAM_NO`. |

### `room:sync`

Asks for the snapshot of the user's room, e.g. after a reconnect. No payload.
The socket gets `room:state`, `chat:history`, and then `game:state` while a
game runs, before the acknowledgement. The explainer of a running round also gets
`word:assigned` with the word on their screen.

| `code`        | When                    |
| ------------- | ----------------------- |
| `NOT_IN_ROOM` | The user is in no room. |

A lobby none of whose players has been online for 30 minutes is closed by
the server's clean-up (every 5 minutes), its players out of it: a client
that comes back after that gets `NOT_IN_ROOM`, and `GET /api/v1/me/room`
answers 204. The players are told nothing, none of them is connected. A room
with a running game is never closed this way.

### Host rights

`room:settings`, `room:kick`, `room:host` and `game:start` are for the room's host
(`hostId` of `room:state`), in the lobby only: host rights end when the game
starts. Refusals they share:

| `code`           | When                                   |
| ---------------- | -------------------------------------- |
| `ROOM_NOT_FOUND` | No open room has this code.            |
| `NOT_IN_ROOM`    | The user is not a player of this room. |
| `NOT_HOST`       | The user is a player, not the host.    |
| `ROOM_IN_GAME`   | A game is running.                     |

### `room:settings`

Changes the room's settings, with the rules of `POST /api/v1/rooms`. A field
left out keeps its value; `null` is refused. The scoring rules and the
dictionary version stay as the room was created.

```ts
{
  code: string;
  language?: 'en' | 'ru' | 'uk';
  themeId?: number;
  roundSeconds?: 30 | 60 | 90;
  targetScore?: number; // 10–100
}
```

On a change the room gets `room:state`; settings the room already has change
nothing.

| `code`              | When                                                                                                                                                                   |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `VALIDATION_FAILED` | A field breaks its rule; no field at all is `NOTHING_TO_UPDATE` (`field` ''); a theme without words in the room's (new) language is `THEME_NOT_PLAYABLE` on `themeId`. |

### `room:kick`

Removes a player from the room. They get `room:kicked` and may join again.

```ts
{
  code: string;
  userId: string;
}
```

| `code`              | When                                             |
| ------------------- | ------------------------------------------------ |
| `PLAYER_NOT_FOUND`  | The user is not a player of this room.           |
| `CANNOT_KICK_SELF`  | The host named themselves: `room:leave` instead. |
| `VALIDATION_FAILED` | `userId` is not a user id: `INVALID_USER_ID`.    |

### `room:host`

Hands the host rights to another player of the room. Naming oneself changes
nothing. Without it, the rights pass only when the host leaves (to the player
who joined first).

```ts
{
  code: string;
  userId: string;
}
```

The room gets `room:state` with the new `hostId`.

| `code`              | When                                          |
| ------------------- | --------------------------------------------- |
| `PLAYER_NOT_FOUND`  | The user is not a player of this room.        |
| `VALIDATION_FAILED` | `userId` is not a user id: `INVALID_USER_ID`. |

### `game:start`

Starts the game of the room. Every player must be in a team, and each team
needs 2 players (teams may differ in size, up to 6).

```ts
{
  code: string;
}
```

The room gets `room:state` with `status: 'playing'` and `game:state`: both
teams at 0, a team picked at random plays first, and round 1 is `ready` with
its explainer picked at random from that team. The game plays the theme's
words of the room's dictionary version (as the room was created). The
lobby's events (`team:join`, the host rights) are then `ROOM_IN_GAME`.

| `code`                | When                                                                        |
| --------------------- | --------------------------------------------------------------------------- |
| `PLAYER_WITHOUT_TEAM` | A player of the room has no team.                                           |
| `TEAM_TOO_SMALL`      | A team has fewer than 2 players.                                            |
| `NO_WORDS`            | The theme has no word in the room's dictionary version: pick another theme. |
| `ROOM_IN_GAME`        | The game already runs; of two starts at the same time, one succeeds.        |
| `MAINTENANCE_MODE`    | The server is under maintenance (`server:maintenance`): no game starts.     |

### `round:start`

The explainer starts their round, while it is `ready` (the explainer is
`round.explainerId` of `game:state`). The server sets the deadline by its
own clock, shows the first word to the explainer and ends the round itself
when the time runs out.

```ts
{
  code: string;
}
```

The room gets `round:started` and `game:state`; the explainer gets
`word:assigned`. Starting the running round again changes nothing and is
`{ ok: true }`.

| `code`              | When                                             |
| ------------------- | ------------------------------------------------ |
| `NOT_IN_ROOM`       | The user is not a player of this room.           |
| `GAME_NOT_RUNNING`  | The room plays no game.                          |
| `NOT_EXPLAINER`     | The user is not the explainer of the open round. |
| `ROUND_NOT_READY`   | The round is not waiting for its start.          |
| `GAME_PAUSED`       | The game is paused: a team is short of players.  |
| `VALIDATION_FAILED` | `code` is not a room code.                       |

### `chat:message`

A message to the room's chat (game rules, section 6). The server decides what
it is from the sender's place in the game:

| When                                                         | Who writes                        | What it is                                | Length                     |
| ------------------------------------------------------------ | --------------------------------- | ----------------------------------------- | -------------------------- |
| No game runs (the lobby)                                     | every player of the room          | `lobby`                                   | 1–1000 characters          |
| A round runs (`active`, before its `endsAt`)                 | the explainer                     | `explanation` (hint)                      | 1–1000 characters          |
|                                                              | a guesser of the explainer's team | `answer`                                  | 1–64 characters, ≤ 5 words |
|                                                              | the other team                    | refused: they only read (`NOT_YOUR_TURN`) |                            |
| A game runs, no round does (ready, paused, its time just up) | every player of the game          | `lobby`                                   | 1–1000 characters          |

```ts
{
  code: string;
  clientId: string; // a UUID the client makes for each new message
  text: string; // trimmed by the server
}
```

The room gets the message as `chat:message`. An answer must name the whole
word; case, spaces and punctuation at the ends are ignored, nothing else is
(game rules, section 8). The first right answer the server takes counts:
`word:guessed` and `score:updated` follow, and the explainer gets the next
word. A wrong one is only a message. An answer that reaches the server after
the deadline is a plain message and never scores.

**Sending again.** A client that got no acknowledgement (a lost connection)
sends the message again with the same `clientId`: it is acknowledged with
`{ ok: true }`, but neither stored nor delivered a second time, and an answer
is not checked again. `clientId` is unique per user, not per room.

**Rate limit.** 5 messages per 5 seconds per user, on all their sockets and
instances, refused ones included. The sixth in the window is refused with
`CHAT_RATE_LIMITED` and `details: { retryAfterMs }`, the time until the
window ends; the message is not taken, send it again after that time.

| `code`              | When                                                                                                                                                                                                                                |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NOT_IN_ROOM`       | The user is not a player of this room.                                                                                                                                                                                              |
| `NOT_YOUR_TURN`     | A round runs and the user is in the other team.                                                                                                                                                                                     |
| `CHAT_RATE_LIMITED` | More than 5 messages in 5 seconds; `details.retryAfterMs` says when to send again.                                                                                                                                                  |
| `VALIDATION_FAILED` | `clientId` is not a UUID (`INVALID_CLIENT_ID`); `text` is empty (`MUST_NOT_BE_EMPTY`) or longer than 1000 (`MAX_STRING_LENGTH_1000`); an answer is longer than 64 (`MAX_STRING_LENGTH_64`) or of more than 5 words (`MAX_WORDS_5`). |

### `word:skip`

The explainer skips the word, within the room's `skipLimit` per round. The
team loses `skipPenalty` (never below 0), the streak starts again, and the
skipped word goes to the end of the deck.

```ts
{
  code: string;
  wordNumber?: number; // of word:assigned: the word on the explainer's screen
}
```

**Send `wordNumber`.** The word may be guessed just before the skip arrives.
With the number the skip is then refused as `WORD_CHANGED` and changes
nothing; without it, the next word is skipped and costs a point. A skip sent
again after a lost acknowledgement never counts twice either.

The room gets `word:skipped` and `score:updated`, the explainer the next word.
When the skipped word is the only one left, the skip counts and the game ends
at once (`game:ended`, `noWords`).

| `code`              | When                                        |
| ------------------- | ------------------------------------------- |
| `NOT_IN_ROOM`       | The user is not a player of this room.      |
| `GAME_NOT_RUNNING`  | The room plays no game.                     |
| `ROUND_NOT_ACTIVE`  | No round runs, or its deadline has passed.  |
| `NOT_EXPLAINER`     | The user does not explain this round.       |
| `WORD_CHANGED`      | `wordNumber` is not the word on the screen. |
| `SKIP_LIMIT`        | The round's skips are used.                 |
| `VALIDATION_FAILED` | `code` is not a room code.                  |
