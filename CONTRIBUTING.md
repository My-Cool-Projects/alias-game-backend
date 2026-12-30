# Contributing

## Branches

- `dev` is where the work comes together.
- `main` is production.

Both change only through a Pull Request; a direct push is refused by a Git hook.
Start your work from the newest `dev` and open the Pull Request to `dev`: it is
squashed into one commit. A release is a Pull Request from `dev` to `main`, merged
with a merge commit.

## Commits

One commit is one logical change, with its tests and documentation. The project
builds and passes its checks after every commit, and each can be reverted alone.

The format is [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/):

```
<type>(<scope>): <subject>

Why the change was needed, and what is worth knowing about it.
```

- Types: `feat`, `fix`, `perf`, `refactor`, `test`, `docs`, `build`, `ci`, `chore`,
  `revert`.
- Scopes: `api`, `db`, `auth`, `rooms`, `game`, `chat`, `words`, `admin`,
  `docker`, `deps`, `ci`, `docs`, `release`.
- The subject is in the imperative mood and lower case, without a full stop. The
  whole first line has 72 characters at most, the other lines 100.
- Everything is in English.

`npm ci` turns on the Git hooks:

- before a commit, the changed files are linted and formatted;
- the message of the commit is checked;
- before a push, the types and the unit tests are checked.

## Before a Pull Request

Run every check of the [README](README.md#checks): the hooks run only a part of
them. In the Pull Request say what changed and why, how it was tested, and what
the frontend will notice.

## Rules of the code

- **Database**: change the schema only with a migration. Never edit a migration
  that is already in `dev`: write a new one. It must work with the previous version
  of the code, because the servers are updated one instance at a time.
- **API**: this repository is the source of truth. Describe a REST change in
  Swagger and a socket change in [docs/socket-events.md](docs/socket-events.md), in
  the same commit. Do not break the frontend that is already released: add the new
  behaviour first, remove the old one once the frontend has moved.
- **Game**: the server decides everything: the score, the time, the answers, the
  turns. Only the explainer may get the current word, and it is never logged.
- **Environment variables**: a new one goes to `src/config`, to every
  `.env.example` it concerns and, for the servers, to `docker-compose.yml`.
- **Secrets**: never commit a `.env`, a password, a key or a copy of a database.
