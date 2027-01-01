# alias-game

Real-time browser word-guessing game Alias for two teams.

## API

REST: Swagger UI at `/api/docs`. Game socket: [docs/socket-events.md](docs/socket-events.md).

## Environments

| Environment | What runs                                                                      | Variables                                                                 |
| ----------- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------- |
| local       | the app on your computer; PostgreSQL, Redis and Mailpit in Docker              | [.env.example](.env.example) → `.env`                                     |
| dev         | the server of the `dev` branch, all in Docker: one instance, emails to Mailpit | [docker/dev/.env.example](docker/dev/.env.example) → `docker/dev/.env`    |
| prod        | the server of `main`, all in Docker: two instances, a real SMTP server         | [docker/prod/.env.example](docker/prod/.env.example) → `docker/prod/.env` |

Copy the template, then change the values: every variable is explained in it.
Never commit a `.env`. Use different passwords and a different
`ACCESS_TOKEN_SECRET` in every environment.

## Requirements

Local:

- Node.js 24.15 or newer (`.nvmrc` names the version in use) and npm 11.6 or newer.
- Docker with Compose, for the databases and the e2e tests.
- Free ports: 3000 (the app), 5432 (PostgreSQL), 6379 (Redis), 1025 and 8025
  (Mailpit). The first three can be changed in `.env`.

A server, dev or prod:

- Docker Engine 25 or newer with Compose. Node.js is not needed.
- Nginx with HTTPS, which passes the requests on: see
  [docker/README.md](docker/README.md#what-the-backend-needs-from-nginx).
- A domain. The site and the API share it.
- A registry with the image of the backend. Prod can also use an image built on
  the server; dev always asks the registry for the newest one.
- For prod, an SMTP server.
- About 4–6 CPU cores and 8 GB of memory for prod: the first estimate of the
  specification, to be checked with a load test.

## Run locally

```bash
npm ci
cp .env.example .env
npm run docker:local:up     # PostgreSQL, Redis, Mailpit
npm run migration:run       # again after every pull that brings new migrations
npm run start:dev           # http://localhost:3000, restarts on changes
```

- http://localhost:3000/ready tells whether the databases answer.
- http://localhost:3000/api/docs is Swagger UI.
- http://localhost:8025 is Mailpit, with every email the app sends.

For a first game, [create an administrator](#create-an-administrator) and
[fill the dictionary](#fill-the-dictionary): a room needs a theme with words.
The site is in the frontend repository, `alias-game-frontend`.

`npm run docker:local:down` stops the databases and keeps their data.

## Run on a server

Dev and prod start in the same way, each with its own folder in `docker/`:

```bash
cp docker/prod/.env.example docker/prod/.env   # once; set the values
docker compose -f docker/prod/docker-compose.yml up -d --wait
```

The migrations run by themselves. The first administrator, updates without
downtime, going back, saving and restoring the database:
[docker/README.md](docker/README.md).

## Checks

```bash
npm run typecheck
npm run lint
npm run format:check
npm test             # unit tests
npm run test:e2e     # needs Docker: starts its own PostgreSQL and Redis, not the local ones
npm run build
```

Run the two test suites one after the other: together they slow each other down
and may time out. What a change needs before a Pull Request is in
[CONTRIBUTING.md](CONTRIBUTING.md).

The load test, 1000 players in 150 rooms, is described in
[load/README.md](load/README.md).

## Structure

```
src/
├─ auth/         accounts, sign-in, sessions, roles
├─ users/        profiles
├─ rooms/        rooms, teams, the host's rights
├─ game/         rounds, turns, answers, score, pauses, recovery after a downtime
├─ chat/         messages of a room and a game
├─ words/        the dictionary: themes and words
├─ stats/        statistics of the players
├─ email/        emails and their queue
├─ maintenance/  regular clean-up of old data
├─ settings/     settings of the server: the maintenance mode
├─ cli/          commands: create an administrator, maintenance mode
├─ database/     connection and migrations
├─ config/       environment variables and their validation
├─ redis/, queue/, websockets/, throttling/, logging/, health/, docs/
│                infrastructure: Redis, BullMQ, sockets, rate limits, logs, checks, Swagger UI
└─ common/       used by several modules
test/            end-to-end tests
docker/          the databases for local work, the servers
load/            the load test (k6)
docs/            the events of the game socket
```

## Create an administrator

Registration never makes an admin. Create one from the command line, with the
database settings of the target environment:

```bash
npm run admin:create -- --email admin@example.com --nickname Admin
```

The password is asked twice and not shown. The account is activated at once.
In a built image, run `npm run admin:create:prod -- ...` instead (no build step).

## Maintenance mode

Before planned work, turn the maintenance mode on, with the database and Redis
settings of the target environment:

```bash
npm run maintenance -- on      # or off, or status
```

While it is on, no room is created and no game starts (`MAINTENANCE_MODE`);
lobbies stay open and running games finish. The running instances warn their
players at once (`server:maintenance`). In a built image, run
`npm run maintenance:prod -- on` instead (no build step).

## Fill the dictionary

Themes and words are managed by an admin through the API (see Swagger UI at
`/api/docs`): `/api/v1/admin/themes` and `/api/v1/admin/words`. Create a
theme, then add up to 500 words of one game language per request; words the
theme already has are skipped, so a request can be sent again. Words are never
edited or deleted: a change or a delete retires the word, and rooms created
before keep playing it.

In Swagger UI, sign in with `POST /auth/login`, put the `accessToken` into
**Authorize**, then send for example (`themeId` is the `id` from the first
answer):

```
POST /api/v1/admin/themes   { "code": "travel", "titles": { "en": "Travel", "ru": "Путешествия", "uk": "Подорожі" } }
POST /api/v1/admin/words    { "themeId": 1, "language": "en", "texts": ["lighthouse", "suitcase"] }
```

## Common problems

- **`Invalid environment variables`** at the start: the lines below it name each
  variable and what is wrong. Compare `.env` with `.env.example`: a pull may
  have brought a new one. Restart the app after changing `.env`.
- **A port is already in use**: change `PORT`, `DATABASE_PORT` or `REDIS_PORT` in
  `.env`. If `PORT` changes, change `BACKEND_URL` of the frontend too.
- **`password authentication failed`**: PostgreSQL takes `DATABASE_PASSWORD` only
  when it creates its volume, so a later change in `.env` does not reach it. Put
  the earlier password back, or change it in the database with
  `ALTER USER <DATABASE_USER> PASSWORD '<new password>'`.
- **`relation ... does not exist`**: run `npm run migration:run`.
- **A room cannot be created (`THEME_NOT_PLAYABLE`)**: the theme has no words in
  the language of the game. [Fill the dictionary](#fill-the-dictionary).
- **No email arrives**: locally they are all in Mailpit, http://localhost:8025. An
  SMTP server without TLS is refused, except on `localhost` and `*.localhost`.
- **The sign-in is lost after a reload**: the session cookie is `Secure`, so a
  browser keeps it only over HTTPS or on `localhost`.
- **REST works, but the socket is refused**: add the address of the site, as the
  browser shows it, to `CORS_ORIGINS`.
- **`429 Too Many Requests`** while testing locally: set `THROTTLE_ENABLED=false`.
  Production does not start with it.
- **On a server, one player's requests use up the limit of all**: the backend sees
  the address of Nginx only. Check `X-Forwarded-For` and `TRUST_PROXY`.
