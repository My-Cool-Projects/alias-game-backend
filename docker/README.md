# Docker

| Folder   | For                                                                       |
| -------- | ------------------------------------------------------------------------- |
| `local/` | PostgreSQL, Redis and Mailpit for development (`npm run docker:local:up`) |
| `dev/`   | the server of the `dev` branch: one instance, emails go to Mailpit        |
| `prod/`  | the server of `main`: two instances                                       |

`Dockerfile` builds the image of the backend. Nginx is not a part of this
repository: it is set up on the server.

## Server

The commands are for production; for the dev server use `docker/dev`.

```bash
docker build -t <image>:<tag> .                # then push it to the registry
cp docker/prod/.env.example docker/prod/.env   # on the server, once; set the values
chmod 600 docker/prod/.env
```

First start:

```bash
docker compose -f docker/prod/docker-compose.yml up -d --wait
docker compose -f docker/prod/docker-compose.yml exec api1 \
  node dist/cli/create-admin.js --email <email> --nickname <nickname>
```

Update: set the new `API_TAG`, save the database, then replace the instances one
by one, so that the site stays open. New migrations run before the first one.

```bash
alias dc='docker compose -f docker/prod/docker-compose.yml'
dc pull
dc exec postgres sh -c 'pg_dump -Fc -U "$POSTGRES_USER" "$POSTGRES_DB"' > backup.dump
dc up -d --wait api1
dc up -d --wait api2
```

To go back, set the earlier `API_TAG` and do the same. Migrations are not undone:
each must work with the previous version of the code.

On the dev server the emails are in Mailpit, on `127.0.0.1:8025`. Their links open
accounts, so reach it through an SSH tunnel: `ssh -L 8025:127.0.0.1:8025 <server>`.

Maintenance mode: `dc exec api1 node dist/cli/maintenance.js on|off|status`.

## What the backend needs from Nginx

- Pass `/api/` and `/socket.io/` on to `127.0.0.1:3001` and `:3002`. No sticky
  sessions: the app connects over WebSocket only.
- `X-Forwarded-For` with the address of the client. `TRUST_PROXY` is the number
  of proxies in front of the backend.
- For `/socket.io/`: `Upgrade` and `Connection` headers and a long
  `proxy_read_timeout`.
- HTTPS: the session cookie is `Secure`.
- Do not pass on `/health` and `/ready`: they are for the server itself.
- A Nginx in a container cannot reach the ports on 127.0.0.1: connect it to the
  network `alias-api-prod_default` and use `api1:3000` and `api2:3000`.
