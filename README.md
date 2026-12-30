# alias-game

Real-time browser word-guessing game Alias for two teams.

## API

REST: Swagger UI at `/api/docs`. Game socket: [docs/socket-events.md](docs/socket-events.md).

## Servers

The image and the compose files: [docker/README.md](docker/README.md).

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
