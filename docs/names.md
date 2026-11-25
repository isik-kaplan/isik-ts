# Public names (`@isikk/core`)

Every name this library puts where a browser, a device or a server can see it is an option with a
default. None of the defaults says "isik": they are the standard names, or plain ones a project can
keep or replace.

| name                            | option on                                 | default         |
| ------------------------------- | ----------------------------------------- | --------------- |
| `sync.name`                     | `openSyncEngine`: database, channel, lock | `sync-<user>`   |
| `sync.protocolHeader`           | `openSyncEngine`                          | `Sync-Protocol` |
| `sync.syncPath`                 | `openSyncEngine`                          | `/sync`         |
| `djangoFetch.csrfCookieName`    | `createDjangoFetch`                       | `csrftoken`     |
| `djangoFetch.csrfHeaderName`    | `createDjangoFetch`                       | `X-CSRFToken`   |
| `djangoFetch.correlationHeader` | `createDjangoFetch`                       | `X-Request-Id`  |
| `codegen.correlationHeader`     | `generateClient`, `--correlation-header`  | `X-Request-Id`  |

`Idempotency-Key`, `If-Match` and `ETag` are the HTTP standard's own and are not configurable.

## publicNames

The client's half of isik's `check public_names`: hand it the options the app passes, and it lists each
name with its value and whether that is still the default. Only the surfaces given are listed.

```typescript
import { publicNames } from '@isikk/core'

publicNames({ sync: engineOptions, djangoFetch: fetchOptions, codegen: { correlationHeader: 'X-Trace' } })
// [{ name: 'sync.name', value: 'sync-u1', default: 'sync-u1', isDefault: true }, ...]

// In a test: nothing public left at its default.
expect(publicNames({ sync: engineOptions }).filter((n) => n.isDefault)).toEqual([])
```

`defaultSyncName(user)` is the engine's default `name`: `sync-` and the user, with each byte outside
`A-Z a-z 0-9 . -` written as `_` and two hex digits, so it is safe as a file name and no two users
share one.
