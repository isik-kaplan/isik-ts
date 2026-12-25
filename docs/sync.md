# sync (`@isikk/core/sync`, `@isikk/core/sync/react`)

Offline sync for an API that speaks the isik sync protocol: a local copy of the user's rows on the
device, writes that work offline and reach the server later, and a feed that keeps the copy current.
Web (IndexedDB) and mobile (expo-sqlite) share one engine.

The protocol is `protocol/sync/v1/` in this repository: `PROTOCOL.md`, a JSON Schema for every
message, and the fixtures both sides run. This page is the client.

## Setup

```typescript
import { createDjangoFetch } from '@isikk/core'
import { createIndexedDBAdapter, openSyncEngine } from '@isikk/core/sync'

import openapi from './openapi.json'
import type { components } from './schema'

type Tables = { tasks: components['schemas']['Task']; projects: components['schemas']['Project'] }

const engine = await openSyncEngine<Tables>({
  adapter: createIndexedDBAdapter(),
  user: session.user.id,
  document: openapi, // its `x-sync` extensions name the synced resources
  baseUrl: 'https://api.example.com',
  fetch: createDjangoFetch({ baseUrl: 'https://api.example.com' }),
  debounce: 500, // the timings are the project's: unset, each trigger is off
  interval: 30_000,
  backoff: { base: 1_000, max: 300_000 },
})
engine.start()
```

On React Native, the adapter is SQLite through expo-sqlite, and `foreground` brings `AppState` in:

```typescript
import { createSQLiteAdapter, expoSQLite, openSyncEngine } from '@isikk/core/sync'

import * as SQLite from 'expo-sqlite'
import { AppState } from 'react-native'

const engine = await openSyncEngine<Tables>({
  adapter: createSQLiteAdapter(expoSQLite(SQLite)),
  foreground: (onForeground) => {
    const subscription = AppState.addEventListener('change', (state) => state === 'active' && onForeground())
    return () => subscription.remove()
  },
  // ...as above
})
```

React Native has no Web Crypto until a polyfill provides it: the engine's ids and `Idempotency-Key`s
are drawn from `crypto.getRandomValues`. Install `expo-crypto` (or
`react-native-get-random-values`) and import it before the engine opens; without it, `openSyncEngine`
throws at once, naming the polyfill, unless `generateId` and `generateKey` are both given.

`expoSQLite` makes statements and transactions take turns. expo-sqlite runs an exclusive
transaction on a connection of its own, and a statement on the main connection meanwhile would fail
with `database is locked`.

`createMemoryAdapter()` keeps everything in memory: for tests, and for server rendering.

| option           | default                        |                                                                                                               |
| ---------------- | ------------------------------ | ------------------------------------------------------------------------------------------------------------- |
| `syncPath`       | `'/sync'`                      | where the server mounted its sync routes under `baseUrl`: a router under `v0/` is `'/v0/sync'`                |
| `protocolHeader` | `'Sync-Protocol'`              | the header naming the protocol version; the server's setting must match                                       |
| `name`           | `sync-<user>`                  | the local database's, BroadcastChannel's and Web Lock's name; two apps on one origin must give different ones |
| `push`           | `batchPush`                    | `restPush` replays each write through its REST endpoint instead; a project can pass its own `PushStrategy`    |
| `batchSize`      | none                           | the most writes one push carries; the server's advertised limit caps it too                                   |
| `pageSize`       | the server's                   | the feed's `limit`                                                                                            |
| `debounce`       | off                            | how long after a local write a sync starts                                                                    |
| `interval`       | off                            | how often to sync while visible; `0` is off too                                                               |
| `backoff`        | off                            | `{ base, max }`: the wait before retrying a failure, doubling; off, the next trigger retries                  |
| `locks`          | `navigator.locks`              | `null` keeps the lock to the page                                                                             |
| `broadcast`      | when `BroadcastChannel` exists | tell other tabs of changes                                                                                    |

`baseUrl` is the API's origin, not the router's mount point: each resource is requested at `baseUrl`
plus its path in the schema (`/v0/tasks/`), so a prefix there would be doubled. The sync routes are
`baseUrl` + `syncPath` + `/capabilities`, `/changes` and `/push`; a server can mount them anywhere,
and `syncPath` says where. If one answers `404`, the engine pauses (`paused: 'not_found'`) with an
error naming the URL it tried, rather than retrying a route that is not there.

The default `name` is safe as a file name: each character of the user outside `A-Z a-z 0-9 . -` is
escaped. A `name` of the project's own goes into the file name as given, so keep it to those
characters and `_`.

There is no default batch size: the server says what it takes (`GET <syncPath>/capabilities`, or a `413`),
and the project may say less. Nor are there default timings: how soon after a write, how often, and how
long to wait after a failure are the project's to set, and a trigger left unset never fires. A server's
`Retry-After` is honoured whether or not `backoff` is set.

`restPush` reads a REST 412 as isik writes it, `{current}` with its token in `current.etag` or the
`ETag` header. For a server that answers another way, `createRestPush({ conflictOf })` takes a
[`ConflictReader`](http.md#readconflict) of its own: `push: createRestPush({ conflictOf })`.

## Reading and writing

```typescript
await engine.get('tasks', id)
await engine.query('tasks', { index: ['project', 'due'], equals: [projectId] })
await engine.query('tasks', { index: ['project', 'due'], lower: [projectId, '2026-01-01'], upper: [projectId] })
await engine.count('tasks')

const task = await engine.create('tasks', { title: 'New', owner: me }) // a uuid7 id unless one is given
await engine.update('tasks', task.id, { done: true })
await engine.remove('tasks', task.id)
await engine.upsert('fills', { tank: tankId }, { litres }) // the one row matching, or a new one
```

- A query is by id, or over one of the `indexed` field lists `x-sync` declares, by a prefix (`equals`)
  or bounds (`lower`, `upper`, either open). Values order null, false, true, numbers, strings.
- A write lands in the local row at once and queues for the server. Writes to one row fold while they
  wait: updates merge into one, keeping each field's original value as the base for the 412 check; an
  update to a queued create goes into the create; a delete of a queued create cancels both.
- A write naming a row this device created and has not yet sent - a task's `project` - waits for that
  create, and goes in the same push, after it.
- `upsert(model, match, patch)` changes the one row `match` names, or creates one from both. It looks
  up and writes in one transaction, so a second upsert finds the first's row even before a live query
  shows it: for a row written again and again, a tank's level every few seconds, it never makes two.
  `match` is the primary key, or exactly the fields of one `indexed` entry, in any order; more than one
  matching row is an `AmbiguousMatchError`. Creating by `create` after a live query said "none" can
  make two, since the query lags the writes.

## Edits of rows that aren't synced

Staff may edit one person of thousands, and the device shouldn't hold them all. Name such a model in `queued`, and an
edit of a row the app has loaded waits in the same queue as the synced writes:

```typescript
type Queued = { users: components['schemas']['User'] }

const engine = await openSyncEngine<Tables, Queued>({
  // ...as above
  queued: { users: { path: '/v0/users/', unordered: ['labels'] } }, // `primary_key` too, when it isn't `id`
})

await engine.queueUpdate('users', user.id, { name }, { row: user, etag, label: `${user.name}: name` })
const shown = await engine.withQueued('users', user) // the loaded row with its queued edits on top
```

- It goes out as a `PATCH` of `<path><id>/` with `If-Match`, always by REST and after the synced writes, whatever `push`
  is. Only a change of an existing row can be queued, not a create, a delete or an action.
- `pendingEntries`, `pendingFor`, the counts, `usePendingWrites`, `wipe()` and `goOffline()` treat it as any other write.
  Its entry has the `label`, and a change event names its model, so
  `useLiveQuery(engine, (e) => e.withQueued('users', user), [user], { models: ['users'] })` stays current.
- `unordered` names the fields whose list the server gives in any order, such as ids of labels.
- A `412` that already has my values is done: the first answer was lost. Otherwise it's sent again or a conflict, as below.
  The conflict's `current` has only the fields the edit changes. When the user may no longer read the row, `current` is
  empty and `hidden` is true.
- The device stores the changed fields' old and new values and the label until the edit is sent, unencrypted. It keeps
  nothing else of the row.
- A validation error comes back as a dead letter, not on the form. While online, send the request directly, and queue the
  edit only when offline or when no answer came.

## What the server answers

| answer                                                   | the write                                                                                                |
| -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `2xx`                                                    | done; the row takes the server's copy                                                                    |
| `412`, my fields untouched                               | sent again at once against the new version                                                               |
| `412`, my fields changed                                 | frozen as a conflict, with the server's row beside it: `takeTheirs(seq)`, `keepMine(seq)`                |
| `400`, `403`, `404`, `409`                               | a dead letter, with the errors: `retryDead(seq)`, `discardDead(seq)`, `exportDead()`; the row rolls back |
| `401`                                                    | the queue pauses until `resume()` - after a fresh login                                                  |
| `404` from the sync route                                | the queue pauses (`not_found`): `baseUrl` or `syncPath` is wrong                                         |
| `428`                                                    | the queue stops: the client sent a write without its etag, a bug                                         |
| `401` or `403` with the code `reauthentication_required` | a dead letter, and the queue goes on: `retryDead(seq)` once the user has confirmed who they are          |
| `5xx`, `429`, no answer                                  | kept, and sent again on the next sync - under the same key when no answer came, so it cannot run twice   |

A delete answered `404` is done. A row the feed deletes takes its queued updates to the dead letters
(they can never land); a revoked scope takes its rows' writes there too. Nothing is dropped silently.

## The feed

- A first sync, a `410`, a granted scope, and a table whose `x-sync` hash changed are each a snapshot.
  A snapshot is staged and swapped in when it ends, so the rows shown never half-update.
- A table whose hash changed is emptied - keeping rows with writes queued - and snapshotted alone.
- A revoked scope's rows are deleted at once.
- The server's changes apply under the row's own queued writes: a field I changed shows mine until it
  lands, the rest show theirs.

## When it syncs

`start()` syncs at once, then on `online`, on the page becoming visible (or `foreground`), and - when
the project sets them - a `debounce` after each local write, on the `interval` while visible, and a
`backoff` after a failure. One sync - push, pull, push - runs at a time across tabs, under one Web
Lock; tabs hear each other's writes over `BroadcastChannel`. `sync()` syncs now. `stop()` and
`close()` end it.

## Going offline

The app, or its user, decides when to go offline and when to come back; the engine only does it.

```typescript
await engine.syncFully({ onProgress: setProgress }) // leave with everything pushed and fresh data
await engine.goOffline()
// ...reads and writes work as ever; writes queue
await engine.goOnline()
await engine.syncFully({ onProgress: setProgress })
```

- `goOffline()` stops every network call: no pull, no push, no trigger. It isn't `stop()`: reads and
  writes go on, and the queue fills. It holds across restarts and in every tab, and resolves once no
  sync is in flight. `status().mode` is `'offline'` meanwhile, beside `online`, which still means
  whether the last request reached the server.
- While offline, `sync()` and `syncFully()` reject with `OfflineModeError`.
- `goOnline()` lets the triggers sync again. It starts no sync itself: run `syncFully()` for that, to
  show the progress screen.
- `syncFully({ onProgress, signal })` pushes everything queued when it was called and pulls until the
  feed has nothing more. Writes made while it runs wait for the next sync, so it always ends. It
  resolves with `{ conflicts, dead }`, which don't fail it, and rejects with `SyncUnreachableError`
  (out of reach, `429`, `5xx`; `retryAfter` in seconds), `SyncPausedError` (`reason`), or the signal's
  reason once it aborts - checked between requests.

Progress is data, reported by every sync, whatever started it:

```typescript
type SyncProgress =
  | { phase: 'push'; sent: number; total: number }
  | { phase: 'pull'; received: number; remaining: number | null }
  | { phase: 'snapshot'; scope: string | null; model: string | null; received: number; total: number | null }
```

`total` for a push is what is left to send plus what was sent, so it grows when a write is sent again.
`remaining` and a snapshot's `total` come from the server, and are `null` from one that doesn't send
them; `remaining` is an estimate that never undercounts. `engine.progress()` is the running sync's,
`null` at rest, and `subscribeProgress` hears each change.

## Status, the queue, logging out

```typescript
engine.status() // { mode, online, syncing, paused, lastSyncedAt, pending, conflicts, dead, loading, error }
await engine.pendingCounts()
await engine.pendingEntries({ state: 'conflict', offset: 0, limit: 50 })
await engine.deadLetters({ offset: 0, limit: 50 })
await engine.discardPending(seq) // cancels a write that still waits: true, or false when it no longer does

await engine.wipe() // on an explicit logout: throws PendingWritesError while anything is unsent
await engine.wipe({ force: true }) // after warning the user
```

`discardPending` puts the row back to the server's copy with whatever else is queued for it, and works for synced writes
and queued edits alike.

- It resolves to `false`, changing nothing, once the write is being sent, was sent, or is in conflict (`takeTheirs` drops
  that one).
- Cancelling a queued create cancels the later writes to that row too. When other rows' writes name the row, it rejects
  with `DependentWritesError` and their `seqs`: cancel those first.
- A write whose last send got no answer waits again, and may have reached the server all the same. Cancelling it only
  stops it going again; the next sync, or loading the row, shows what the server holds.

An expired session never wipes anything: the queue pauses on `401` and waits for `resume()`.

## React (`@isikk/core/sync/react`)

Each hook takes the engine first; where it lives is the app's choice.

```tsx
const engine = useContext(EngineContext) // SyncEngine<Tables> | null - null while it opens
const { data: tasks } = useLiveQuery(engine, (e) => e.query('tasks', { index: ['project'], equals: [id] }), [id])
const { create, update, remove, upsert } = useSyncedWrite(engine)
const { queueUpdate, withQueued } = useQueuedWrite(engine)
const { counts, conflicts, dead, takeTheirs, keepMine, discardPending, retryDead, discardDead, exportDead } =
  usePendingWrites(engine, {
    limit: 20,
  })
const { mode, online, syncing, paused } = useSyncStatus(engine)
const progress = useSyncProgress(engine) // null while no sync runs
```

`useLiveQuery` reruns on any change to the local store - this tab's, another's, a pull's - or only on
the `models` it names. Its `status` is `'loading'` until the first read answers, `'ready'` with
`data` - typed as present, so a screen needs no `?? []` - or `'failed'` with `error` and the last good
`data`; a rerun keeps the state it had until it answers. `usePendingWrites` pages; it never loads every queued write.

The hooks keep the engine's own types - `openSyncEngine<Tables>`'s, or an app's type around it - and
each takes `null` for an engine still opening, so a screen needs no loading wrapper around its body:
`useLiveQuery` and `usePendingWrites` are `loading`, `useSyncStatus` and `useSyncProgress` are `null`,
and the writes and actions reject with `EngineNotOpenError` until the engine is there.

## Testing

```typescript
import { memoryEngine } from '@isikk/core/sync'

const engine = await memoryEngine<Tables>({ document: openapi })
```

An engine in memory, not started, with no server, no Web Lock and no other tab. Reads and writes work
as in the app and queue; a sync finds the server out of reach at once, never hangs. Any of
`openSyncEngine`'s options replaces its default - `fetch` to give it a server, `user`, `adapter`.

## Writing an adapter or a push strategy

An adapter implements `StoreAdapter`: string-keyed records with string index values, ranges over
them, and transactions that end once a macrotask passes with no operation outstanding (IndexedDB's
rule - `createTxGuard` gives it to a backend without one). A push strategy is
`(entries, context) => Promise<{ results, refused? }>`. `context.url(path)` resolves a REST path,
`context.syncUrl('/push')` a sync route under `syncPath`, and `context.protocolHeaders` is the header to
send with it.
