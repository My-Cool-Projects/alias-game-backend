# Load test of the game

A [k6](https://grafana.com/docs/k6/latest/) script in which 1000 players in 150
rooms play real games: they sign in, join a room, write hints and answers, skip
words and reconnect. It checks the goals of the technical specification (C8):

| Goal                                                | Threshold                                      |
| --------------------------------------------------- | ---------------------------------------------- |
| An event is acknowledged within 200 ms (p95)        | `event_ack: p(95)<200`                         |
| A message reaches the other players in 200 ms (p95) | `chat_delivery: p(95)<200`                     |
| No message is lost                                  | `messages_lost: count==0`                      |
| After a restart everybody is back within 30 seconds | `reconnect_time: max<30000`                    |
| Every room played, nothing else went wrong          | `games_started`, `unexpected_errors`, `checks` |

k6 is a program of its own, not an npm package: `brew install k6`, or see
[its installation](https://grafana.com/docs/k6/latest/set-up/install-k6/).

## Prepare

The test has its own PostgreSQL and Redis (ports 5442 and 6389), so nothing of
the local database is touched. From the root of the project:

```bash
cp load/.env.example load/.env
docker compose --env-file load/.env -f load/docker-compose.yml up -d --wait
npm run build
node --env-file=load/.env node_modules/typeorm/cli.js migration:run -d dist/database/data-source.js
node --env-file=load/.env load/seed.js        # 1000 accounts, 500 words
```

Start two servers, each in its own terminal:

```bash
ulimit -n 8192    # every connection is an open file, macOS allows 256
node --env-file=load/.env dist/main.js
```

```bash
ulimit -n 8192
PORT=3101 node --env-file=load/.env dist/main.js
```

## Run

Start small, and go on when it is green. In a third terminal:

```bash
ulimit -n 8192

# 1. One room, about a minute and a half: does everything work?
k6 run -e PLAYERS=6 -e ROOMS=1 -e RAMP_SECONDS=5 -e HOLD_SECONDS=75 load/game.js

# 2. A tenth of the load
k6 run -e PLAYERS=100 -e ROOMS=15 -e RAMP_SECONDS=30 -e HOLD_SECONDS=120 \
  -e BASE_URLS=http://localhost:3100,http://localhost:3101 load/game.js

# 3. The whole load: 1000 players, 150 rooms
k6 run -e BASE_URLS=http://localhost:3100,http://localhost:3101 load/game.js
```

| Variable       | Default                 | Meaning                                                     |
| -------------- | ----------------------- | ----------------------------------------------------------- |
| `BASE_URLS`    | `http://localhost:3100` | The servers, separated by commas; players spread over them  |
| `PLAYERS`      | `1000`                  | Players, one virtual user each; as many accounts are needed |
| `ROOMS`        | `150`                   | Rooms; each gets 4 to 12 players                            |
| `RAMP_SECONDS` | `180`                   | Players come one by one over this time                      |
| `HOLD_SECONDS` | `300`                   | Everybody plays for this time                               |

The whole load is roughly 100 messages a second, each delivered to the 6 or 7
players of its room. For more, lower the pauses of `between()` in
`lib/player.js`; a player may send 5 messages in 5 seconds, not more.

Do not shorten the ramp much: a sign-in takes the server a good part of a second
of work, on purpose (scrypt), and the sign-ins would then slow the games down.

### A restart during the test

While run 3 plays (after the ramp), stop the second server with Ctrl+C and
start it again. Its players move to the first one. `reconnect_time` shows how
long that took, `messages_lost` must stay 0.

## Read the result

A green tick next to a threshold: the goal is met. A broken one makes k6 exit
with code 99. Look at `p(95)`, not at the average: one player in twenty waits
longer than that.

- `event_ack` is the server alone; `chat_delivery` also has the way through
  Redis to the players on the other server. Only the second one high: look at
  Redis and the number of messages.
- `unexpected_errors` comes with lines such as
  `player 17, room K7P2QX9M: chat:message -> CHAT_RATE_LIMITED`.
- The `name` of an HTTP request and the `event` of a socket event are tags. A
  threshold for one of them: `'event_ack{event:chat:message}': ['p(95)<200']`.
- k6, the servers and the databases share one computer here. A result on a
  laptop shows mistakes and compares two versions; the capacity of the real
  server is known only from a run against a server like it, with k6 elsewhere.

Never run it against production: it needs the rate limits off.

## Clean up

```bash
docker compose --env-file load/.env -f load/docker-compose.yml down -v
```

## How it is written

```
load/
├─ game.js              options, the rooms (setup), the visit of a player
├─ seed.js              accounts and words, run by Node.js, not by k6
└─ lib/
   ├─ player.js         how a player plays and reconnects
   ├─ game-socket.js    Socket.IO over the plain WebSocket of k6
   ├─ message-log.js    finds lost messages by the numbers in their ids
   ├─ api.js            REST: sign-in, rooms
   ├─ metrics.js        what is measured
   └─ data.js           names and words, shared with seed.js
```

A change of the socket's contract ([docs/socket-events.md](../docs/socket-events.md))
changes `lib/` too.
