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
- Messages are at most 16 KiB.

```ts
const socket = io(`${API_URL}/v1/game`, { transports: ['websocket'], auth: { token } });
```

### Handshake errors

A refused handshake fires `connect_error` on the client:

| `error.message` | `error.data`               | Meaning                                                                                              | The client                                                                                                                                            |
| --------------- | -------------------------- | ---------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `UNAUTHORIZED`  | `{ code: 'UNAUTHORIZED' }` | No token, or it is invalid or expired, its session ended or was replaced, or the account is blocked. | Refreshes the access token (`POST /api/v1/auth/refresh`), sets `socket.auth.token` and connects again. If the refresh fails, the user signs in again. |

A refused origin or transport also ends in `connect_error`, with Socket.IO's
own message.

### Session of a socket

The token is checked once, at the handshake. The socket then belongs to the
session the token was issued for (its `sid`), and every event is checked
against that session, not against the token: the access token expires after
15 minutes, the socket stays open.

When the session ends, the server closes its sockets on every instance (see
`session:revoked`). An event that arrives meanwhile is refused (see Errors).

## Errors

An event refused because its session ended gets an `exception` event, as
Socket.IO gateways in NestJS send it:

```json
{
  "status": "error",
  "statusCode": 401,
  "errorCode": "SESSION_ENDED",
  "message": "The session has ended"
}
```

`errorCode` is `SESSION_ENDED` or `SESSION_REPLACED`. Acknowledgements of the
form `{ ok: true }` / `{ ok: false, code }` come with the lobby events.

## Server to client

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

## Client to server

No events yet: the lobby events come next.
