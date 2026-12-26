# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project
adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.36.0] - 2026-12-26

### Added

- Typed texts that become a reference by themselves (`ORD-10`), as isik's kinds declare them: pass `typed` to
  `createReferenceSearch`, and `ReferencePicker` converts them as they're typed or pasted.
- Filters in the reference picker by keyboard: Alt+Down opens them. `createReferenceSearch` has `openFilters`,
  `closeFilters`, `moveFilter` and `toggleFilter`, its state has `filters`, and `ReferencePicker` has `onFilterInput`.
  `ReferenceFilter` has isik's `type`, `multiple` and `choices`.
- `@isikk/core/sync`: edits of rows that aren't synced can wait in the queue too. Name their models in `queued`, then use
  `queueUpdate` and `withQueued`, or `useQueuedWrite` in React.
- `@isikk/core/sync`: `discardPending` cancels a write that is still waiting, also from `usePendingWrites`.

### Changed

- `@isikk/core/sync`: a write refused with the code `reauthentication_required` is a dead letter to send again. A 401 with
  it paused the whole queue before.
- `PushResult.current` can be `null`, for a row the user may no longer read, and a push strategy's `context.resources` is
  only sure to have `path` and `primary_key`.
- Escape in an open reference picker no longer reaches what is around the editor, such as a dialog.

## [0.35.0] - 2026-12-25

### Added

- References in rich text, as isik's RichTextField stores them: `@isikk/core/richtext/tiptap` has the
  `Reference` node, its `setReferenceShow` command and `findReferences`, which finds what a refused
  save names. `@isikk/core/richtext/references` shows one safely with `displayReference`, needing no
  editor, and holds the search behind a picker in `createReferenceSearch`.
- `@isikk/core/richtext/picker`: `ReferencePicker` asks for a reference where its kind's opening is
  typed (`@`, `[[`, whatever the server declares) and puts it in with the keys, a click or the
  closing. It needs `@tiptap/pm`, a new optional peer.
- `docs/purchases.md`: a plan's values are isik's feature effects, from the template's
  `GET /v0/users/me/feature-effects/`. Fetch them again once `unlockAfterPurchase` confirms, and
  type them with the app's own API client.

## [0.34.0] - 2026-12-21

### Added

- `@isikk/core/changelog`: `ReleaseNotes` for `GET /v0/release-notes/`, which the isik template's
  backend serves, `compareVersions` for MAJOR.MINOR.PATCH, `newerRelease` for an app's "a newer
  version is out" line, and `notesFor` / `storeText` for `RELEASE_NOTES/<lang>.md` files.
- `isikk-release` sends release notes to the stores when `release.config.json` has `notes`: Play's
  track release notes and TestFlight's What to Test, one per language. Missing English notes, notes
  that have fallen behind, and text longer than the store takes fail the release before it builds,
  and `--dry-run` checks them before it reads any credential. `releaseNotes` reads them, and
  `notesFiles` orders a notes folder's files: `en.md` first, the rest sorted.

### Fixed

- `docs/purchases.md`: held features come from isik's features list (`/me` has none), and
  `react-native-purchases` should be pinned to 11.x until Expo SDK 58.

## [0.33.0] - 2026-12-20

### Added

- `@isikk/core/purchases`: `PurchasesProvider` sells through a swappable store provider.
  `revenueCatProvider` adapts `react-native-purchases`, which the app passes in; with no key for
  the platform it answers that it isn't configured. `featuresFor` maps entitlements to features by
  the backend's setting. `unlockAfterPurchase` opens what the store granted at once, then asks the
  backend with backoff until it agrees.

## [0.32.0] - 2026-12-20

### Added

- `isikk-release ios|android` and `@isikk/core/release` build an Expo app's release locally and take
  it to TestFlight or a Play track. The settings live in `release.config.json`, and secrets come from
  the Keychain or the environment, never the repo.
  - `--dry-run` checks everything and prints the plan. `--until build` stops at a signed, checked
    artifact.
  - Before building, a release refuses a build number the store already has.
  - iOS signs in a keychain of its own that is always cleaned up, then checks the signature, the push
    entitlement and the version.
  - Android checks the bundle's signer and refuses any permission not on the config's list.
- The package ships `docs/`, so the README's links and each page's references resolve from
  `node_modules/@isikk/core/docs`.

## [0.31.0] - 2026-12-17

### Added

- `@isikk/core/webpush`, the browser half of isik's web push. `subscribeWebPush` subscribes under the
  server's VAPID key, keeping a subscription under the same key and replacing one under another.
  `renewWebPush` runs at each start: it never prompts, follows a rotated or dropped key and gives back
  the body to register again. `unsubscribeWebPush` resolves the endpoint, for removing the device.
  `webPushDevice` turns a subscription into isik's `POST /devices/` body, and `webPushState` and
  `webPushSupported` report what the browser can do.

## [0.30.0] - 2026-12-07

### Added

- `@isikk/core/richtext/tiptap` holds `Variable`, the Tiptap node for isik's rich-text variables.
  It's an inline, selectable atom with `name`, `value` and `source` attrs, each defaulting to null.
  In HTML it's `<span data-variable data-value data-source>`, showing the value, else the source, else
  `{{name}}`. As text it's the value, else `{{name}}`. `isVariableName` checks a name is an
  identifier. The subpath imports `@tiptap/core`; `@isikk/core/richtext` itself still doesn't.

## [0.29.0] - 2026-12-06

### Added

- `@isikk/core/richtext`, the client half of isik's `RichTextField`:
  - `exportTiptapSchema(extensions)` and `exportProseMirrorSchema(schema)` produce the schema file the
    server validates against. Nodes and marks stay in schema order, keys are sorted, and the DOM parts
    and functions are dropped. An `undefined` attr default becomes `null`, so the attr stays optional.
  - `RichText<'tiptap' | 'prosemirror'>`, `isRichText` and `emptyRichText` cover the stored value, and
    `richTextAttachments(doc, { node, attr })` lists the attachment ids a document references.
  - `@tiptap/core` 3 is an optional peer, loaded only by `exportTiptapSchema`.
- `writeProseMirrorSchema(spec, filename, { check })` in `@isikk/core/node` writes that file only when
  it changed. With `check` it writes nothing and throws on drift, naming what changed.

## [0.28.1] - 2026-11-26

Take this if you call `createDjangoFetch` from Next server code: under 0.28.0 and earlier, a
sign-out redirect raised inside a wrapped fetch was swallowed, so a session that should have gone
back to the login page rendered as signed out instead.

### Fixed

- `nameFetchFailures` names only network failures - a `TypeError`, as fetch reports one - and
  rethrows every other error untouched. It wrapped everything, so a Next `redirect()` or
  `notFound()` thrown by a fetch it wrapped lost its identity and never took effect: a cleared session
  rendered as an anonymous visitor instead of redirecting to log in. An abort keeps its `AbortError`
  too. `isFailure` says which errors to name instead.

## [0.28.0] - 2026-11-25

Needs isik 0.62.0 or later on the server: the protocol header's default name changed on both sides.

### Added

- `syncPath` on `openSyncEngine`: where the server mounted its sync routes under `baseUrl`, default
  `'/sync'`. A router under `v0/` is `syncPath: '/v0/sync'`, with `baseUrl` still the API's origin -
  the resources' schema paths already carry the prefix.
- `protocolHeader` on `openSyncEngine`, default `'Sync-Protocol'`, matching isik's
  `SYNC['PROTOCOL_HEADER']`; and `name`, the local database's, BroadcastChannel's and lock's name.
- `publicNames(options)` and `defaultSyncName(user)` in `@isikk/core`: every browser- or wire-visible
  name the library uses - sync, `createDjangoFetch`, codegen - with its value and whether it is still
  the default. The client's half of isik's `check public_names`.
- A sync route answering `404` pauses the engine with `paused: 'not_found'` and an error naming the
  URL, instead of failing quietly on every sync.

### Fixed

- `expoSQLite` makes statements and transactions take turns. A statement on the main connection
  during an exclusive transaction failed with `database is locked` on Android.
- `openSyncEngine` without `crypto.getRandomValues` - React Native before a polyfill - throws at once,
  naming `expo-crypto`, instead of at the first write. The engine's `generateKey` and
  `freshIdempotencyKey` fall back to `getRandomValues` where `randomUUID` is missing, as
  `useIdempotencyKey` already did.

### Changed

- **Breaking:** the database name is `sync-<user>`, escaped to be safe as a file name, not
  `isik-sync:<user>`; Android's expo-sqlite read the colon as a URI scheme and could not open it.
  The old database is not migrated: push pending writes before upgrading, or they stay behind in it.
- **Breaking (wire):** the protocol header is `Sync-Protocol`, not `Isik-Sync-Protocol`, as in the
  protocol's fixtures; `protocolHeader` sets another. Upgrade together with isik 0.62.0.
- **Breaking:** a `PushStrategy`'s context has `syncUrl(path)` and `protocolHeaders` for the sync
  routes; `context.url('/sync/push')` no longer follows `syncPath`. `PausedReason` gains `not_found`.
- `createDjangoFetch`'s default correlation header is written `X-Request-Id`, as codegen's is. Header
  names are case-insensitive, so nothing on the wire changes.

## [0.27.0] - 2026-11-22

### Added

- `engine.upsert(model, match, patch)` in `@isikk/core/sync`: changes the one row `match` names, by
  primary key or exactly one `indexed` entry's fields, or creates it - looked up and written in one
  transaction, so writes racing a live query never make two rows. Several matches are an
  `AmbiguousMatchError`. `useSyncedWrite` carries it.
- `memoryEngine(options)` in `@isikk/core/sync`: an engine for tests, in memory, unstarted, with no
  server (`noServer`), no lock and no broadcast; any `openSyncEngine` option replaces a default.
- `freshIdempotencyKey(generate?)` in `@isikk/core`: a new `Idempotency-Key` header outside React.
- The sync React hooks take `null` for an engine still opening: `useLiveQuery` and
  `usePendingWrites` are `loading`, `useSyncStatus` and `useSyncProgress` are `null`, and writes and
  actions reject with `EngineNotOpenError`.

### Fixed

- The sync React hooks refused an engine opened as `openSyncEngine<Tables>` - the setup the docs
  show - without a cast. Each is now generic over the engine it is given and asks only for the
  members it calls, so a typed engine, or an app's type around one, keeps its types.

### Changed

- **Breaking (types):** `LiveQuery<R>` is a union told apart by a new `status` -
  `'loading' | 'ready' | 'failed'` - beside `loading`, `data` and `error`. With `status === 'ready'`,
  `data` is `R`, not `R | undefined`.
- **Breaking (types):** `useLiveQuery`'s and `useSyncedWrite`'s type parameter is the engine's type
  rather than `SyncEngine<Record<string, Row>>`; `useSyncedWrite` returns `SyncedWrites<E>`, now with
  `upsert`; `useSyncStatus(null)` is `SyncStatus | null`. Code passing an engine as before compiles
  unchanged; explicit type arguments need the engine type.

## [0.26.0] - 2026-11-17

### Added

- `@isikk/core/drf` reads a 400's messages in DRF's `get_full_details()` shape, each one
  `{message, code}`, which isik 0.57.0 sends. `toFormErrors` and so the submit hooks give the same
  strings as from the plain shape, and the new `codesOf(body)` gives each field's codes under the
  same keys (`FormErrorCodes`), for a page to branch on. Before this, those messages were dropped
  and the hooks reported the generic `failure`.
- The submit hooks hand `onRefusal` a second argument, `{ codes }`, read by the envelope's new
  optional `codesOf`. `drfEnvelope` and `allauthEnvelope` both carry one; `codesOf` in
  `@isikk/core/allauth` keys allauth's codes by `param`.
- A 412 is read by a `ConflictReader`, `(body, response) => { current, etag }`, so a server that
  answers 412 its own way can be read: `conflictOf` on the submit hooks (and `createSubmitHooks`),
  and `createRestPush({ conflictOf })` in `@isikk/core/sync`. The default, `readConflict` in
  `@isikk/core`, is isik's `{current}` as before.
- `isikk-gen-client --correlation-header <name>` (`correlationHeader`) names the response header a
  generated client reports as `correlationId`. Default `X-Request-Id`.

### Changed

- `restPush` takes a 412's token from `current.etag` ahead of the `ETag` header, as the submit
  hooks always have.
- A regenerated client quotes its `X-Request-Id` lookup with double quotes; nothing else changes.

## [0.25.0] - 2026-11-15

### Added

- Sync offline mode. The app decides when; the engine only carries it out:
  - `engine.goOffline()` / `engine.goOnline()`. Offline, nothing reaches the network, and reads and
    writes stay local. The mode holds across restarts and tabs, and shows as `status().mode`.
    `goOnline()` starts no sync itself. While offline, `sync()` and `syncFully()` reject with
    `OfflineModeError`.
  - `engine.syncFully({ onProgress, signal })` pushes what was queued when it was called and pulls
    until the feed is done. It resolves with `{ conflicts, dead }` and rejects with
    `SyncUnreachableError` or `SyncPausedError`, which are now exported.
  - Progress, reported by every sync: `{ phase: 'push' | 'pull' | 'snapshot', ... }`, through
    `onProgress`, `engine.progress()` / `subscribeProgress`, and `useSyncProgress(engine)`.
  - `selectBatch` takes `through`, the last `seq` it may select.

### Changed

- **Breaking:** a generated client's `onRequest` `end` event, and `RequestEvent` in
  `@isikk/core/debug`, call the echoed `X-Request-ID` `correlationId` instead of `requestId`. isik
  echoes the request's correlation id, which is the one `createDjangoFetch` forwarded when there was
  one; its own per-request `request_id` never leaves the server. Regenerate clients with
  `isikk-gen-client`.
- **Breaking:** the sync engine sets no timings of its own. With `debounce`, `interval` and `backoff`
  unset, a write starts no sync, nothing syncs on a timer, and a failure waits for the next trigger.
  The old values were 500 ms, 30 s, and 1 s doubling to 5 min; pass them to keep that behaviour. A
  server's `Retry-After` is still honoured. `backoff`, when given, needs both `base` and `max`.

- Sync protocol v1 gains two optional fields for progress bars, without a new version:
  - `remaining` on each `/sync/changes` page estimates the live changes still to come. It is never
    below the real count, and it is `0` when `has_more` is false.
  - `total` on `snapshot_begin` is the number of rows the snapshot will serve.
  - `PROTOCOL.md` now states the rule for v1: fields are only added, and only as optional ones. A
    client ignores a field it doesn't know. Released clients already did.

## [0.24.0] - 2026-11-15

### Added

- `createDjangoFetch({ correlationId })`: on the server, forwards the incoming request's id as
  `X-Request-ID` (`correlationHeader` renames it) to trusted origins, unless a request names its
  own. A render and the API calls it causes then share one id, even when the server calls the API
  directly rather than through the edge.

## [0.23.0] - 2026-11-15

### Added

- `isikk-gen-client` (and `generateClient` from `@isikk/core/codegen`): generates a finished API
  client from an OpenAPI document (YAML or JSON), beside openapi-typescript's types. The output is
  one readable file that imports only those types and needs nothing at runtime but `fetch`.
  - Resources read from the paths: `list` / `create` on a collection, `get` / `update` / `replace` /
    `remove` on its detail, actions named after their sub-paths (`rotate-secret/` →
    `rotateSecret(id, ...)`), a nested route's parents first, a path with no detail named in the same
    words, clashes resolved with a warning, a parameter in the shared prefix (allauth's `{client}`)
    filled once by the client.
  - A collection action that GETs a list is named in the plural (`users/history/` → `histories()`
    beside `history(id)`; `--no-plurals` to keep it singular). A sub-path with several methods names
    its read bare and its writes in the resource's words (`me()`, `updateMe(...)`).
  - `--rename users.collectionStats=allStats` (or `users=people`) for the project's own names, and
    `--include /v0/browser/` for one client of several a document serves.
  - Each call's options are typed per operation: `query`, `headers`, `etag` (`If-Match`, required
    where declared), `idempotencyKey`, `path`, `signal`. Results are openapi-fetch-shaped, for
    `useAPISubmit`.
  - `--keys every-write` (default) will not send a write without an `Idempotency-Key`: it does not
    compile, and throws for an untyped caller; `{ none: 'reason' }` opts out on purpose.
    `--keys declared` requires one only where the operation declares the header, which is how isik
    marks its exemptions. `--keys minted` mints one.
  - `onRequest` on the generated client: an event as each request starts and ends, carrying the
    method, path, URL, idempotency key, etag, status, time and the response's `X-Request-Id`.
- `@isikk/core/debug`: a developer console that is quiet until asked.
  - `debug(true | false | pattern)`, persisted as `localStorage.debug` (the `debug` package's
    convention, `*` and `-` included).
  - `createDebug(namespace)` loggers with `group(label, fn)` nesting, and a replay buffer for what
    was held back (`configureDebug({ buffer })`).
  - `quietConsole()`, a plain function to call above `Sentry.init`. Every call still reaches what
    wraps the console after it, while only enabled namespaces reach the screen.
  - `logRequests(logger)` turns a generated client's `onRequest` events into log lines.
- Dependency: `yaml`, which only the command imports.

## [0.22.0] - 2026-11-12

### Added

- `@isikk/core/sync`: offline sync against the isik sync protocol, version 1 (`protocol/sync/v1/`:
  the prose, a JSON Schema and 25 fixtures the server runs too).
  - `openSyncEngine({ adapter, user, document, baseUrl, ... })`: one local table per resource the
    OpenAPI document's `x-sync` names; `get`, `query` over its declared indexes, `count`; `create`,
    `update`, `remove` that write locally and queue.
  - The queue folds writes to one row, holds a write behind the create of a row it names, pushes in
    batches through `POST /sync/push` (or each through REST with `restPush`, or a project's own
    `PushStrategy`), keeps a key across every uncertain outcome, rebases a 412 whose fields nobody
    touched, and keeps the rest as conflicts (`takeTheirs`, `keepMine`) or dead letters (`retryDead`,
    `discardDead`, `exportDead`) - nothing is dropped silently.
  - The feed: snapshots staged and swapped in whole (first sync, 410, granted scope, a table whose
    schema hash changed - that table alone), scope revocation, the server's changes applied under the
    row's own queued writes.
  - Triggers (start, `online`, visible or `foreground`, a debounce after a write, an interval), one Web
    Lock per sync across tabs, `BroadcastChannel` between them, backoff with `Retry-After`,
    `navigator.storage.persist()`, and `wipe()` that refuses while anything is unsent.
  - Adapters: `createIndexedDBAdapter`, `createSQLiteAdapter` with `expoSQLite(SQLite)` for
    expo-sqlite, `createMemoryAdapter`; one contract suite runs against all three.
  - No batch size is built in: the server advertises its limits, and `batchSize` is the project's.
- `@isikk/core/sync/react`: `useLiveQuery`, `useSyncedWrite`, `usePendingWrites` (counts and pages),
  `useSyncStatus`.

## [0.21.0] - 2026-11-01

### Changed

- `nameFetchFailures`'s fetch is optional. It defaults to the global `fetch`, looked up at call time
  as `createDjangoFetch`'s `baseFetch` already was, so wrapping the global no longer needs a
  `fetch.bind(globalThis)` guard - which also captured whatever `fetch` was at import time and
  missed a fake installed later. `createDjangoFetch({ ..., baseFetch: nameFetchFailures() })`.

## [0.20.0] - 2026-10-24

### Added

- `allowedHosts` on `getRequestOrigin` takes a function entry, `(host) => boolean`, beside strings
  and RegExps - for hosts known at runtime, such as a multi-tenant app's customer domains. The
  `AllowedHost` type is exported from `@isikk/core/next/request`.

### Changed

- Docs: `getRequestOrigin` is for URLs to show, not addresses to fetch from. A server fetching its
  own backend connects to a fixed internal origin and carries the visitor's host and scheme as
  `X-Forwarded-Host` and `X-Forwarded-Proto`. The docs say when that is safe (an API port reachable
  only inside the deployment's network) and why `fallbackHost` is for single-origin deployments
  only.

## [0.19.0] - 2026-10-23

Security defaults are on, with opt-outs. Four of them change behaviour - see **Breaking** below,
with what a project changes for each.

### Changed

- **Breaking:** `@isikk/core/next/cookies` exports plain server functions, not Server Actions. The
  file was `'use server'`, so each export was a public endpoint any visitor could call with any
  name: `getCookie` handed an HttpOnly session cookie to the page's script, and `setCookie` wrote
  any cookie. Calling them from a Server Component, Route Handler or your own Server Action is
  unchanged. A client component that called them directly must now call an action of its own,
  which wraps them and names the cookies it allows:

  ```tsx
  'use server'
  export async function setTheme(theme: 'light' | 'dark') {
    await setCookie('theme', theme, { httpOnly: false })
  }
  ```

- **Breaking:** that `setCookie` writes `HttpOnly; Secure; SameSite=Lax; Path=/` by default.
  `secure` is left off only for a local-dev host over plain http. A cookie the page's script reads
  needs `{ httpOnly: false }`. It takes `httpOnly`, `secure`, `sameSite`, `maxAge` (seconds) and
  `path`; `sameSite: 'none'` without `secure` throws.
- **Breaking:** `getRequestOrigin`'s options are required, and so is `allowedHosts` in them:
  `X-Forwarded-Host` and `Host` are whatever the caller sent. Pass the hosts you answer on, or
  `allowedHosts: 'any'` to keep the old behaviour where a proxy sets the headers:

  ```ts
  // 0.18
  getRequestOrigin(headers)
  // 0.19
  getRequestOrigin(headers, { allowedHosts: ['app.example.com'], fallbackHost: 'app.example.com' })
  ```

- **Breaking:** the browser `setCookie` writes `SameSite=Lax` on every cookie, and `Secure` when
  the page is https. Pass `sameSite: 'None'` (with `secure`) for a cookie that must cross sites, or
  `secure: false` to leave Secure off.
- `DEFAULT_EXEMPT_PATTERNS` needs the trailing slash: `/^\/_next\//` and `/^\/\.well-known\//`.
  `/_nextanything` and `/.well-knownX` were exempt from whatever `runProxyIfPathMatches` guards,
  and no longer are. Only a route at the bare `/_next` or `/.well-known` path itself is affected.
- `onSuccess` receives the success branch only when success is the default test - for
  openapi-fetch, `result.data` is no longer `T | undefined` there, and `data!` can go. With
  `isSuccess` given it still receives the whole result. Each `submit` takes the two shapes as
  separate overloads, plus a last one taking either, for a wrapper that passes options through.

### Added

- `createDjangoFetch({ baseUrl, ... })` in `@isikk/core`: a fetch for a typed client that sends
  Django's CSRF header, forwards the `Cookie` header from the server (`cookieHeader`), and keeps a
  `Request`'s own headers. Both go only to `baseUrl`'s origin unless `forwardTo` names others or
  says `'any'`. `primeUrl` GETs the CSRF cookie first, in the browser, for an unsafe request made
  without one - once for requests made together.
- `nameFetchFailures(fetch)` in `@isikk/core`: a network failure reads `fetch failed: POST
https://api.example.com/v0/orders/ (ECONNREFUSED)`, the original on `cause`. The query string is
  left out unless `{ includeQuery: true }`.
- `getCookie(name, { from: cookieHeader })` reads a `Cookie` request header instead of
  `document.cookie`, with the same parsing and decoding.
- `getSafeRedirect(next, { fallback, allow })`: `allow(url)` lets an absolute http(s) URL through
  when it answers true. It is never asked about `javascript:`, `data:` or a protocol-relative path.
  A string second argument is still the fallback.
- `fallbackHost` on `getRequestOrigin`: a host outside `allowedHosts`, or none, gives its origin
  instead of throwing, with the protocol from `isLocalDevHost`.
- `isPlainHttpLocalDev(headers)` in `@isikk/core/next/request`.
- `createSessionGuards<T, S>(fetchState, { sessionOf, redirectFor })` and `getState()`: the fetch
  may return a state with the session inside, `redirectFor(state)` is asked first by both guards,
  and `getState()` answers the same cached fetch. `createSessionGuards<Session>(fetch)` is unchanged.
- `chainProxies(...handlers)` in `@isikk/core/next/middleware`: the first proxy to return a
  response answers.
- In `@isikk/core/allauth`: `errorsOf(body)` with the `AllauthError` and `AllauthErrorResponse`
  types, and the pending-flow readers `pendingFlow`, `hasPendingVerifyEmail`, `pendingMfaTypes` and
  `needsReauthentication`.
- `onRefusal(result)` on submit options, and bindable on `useAPISubmit`, `useValidatedFormState`,
  `useVersionedFormState` and `createSubmitHooks`: returning true handles a refusal, and nothing is
  reported.

## [0.18.0] - 2026-10-23

### Removed

- **Breaking:** `runMiddlewareIfPathMatches` from `@isikk/core/next/middleware`. It was an exact
  alias of `runProxyIfPathMatches`, kept for code written against Next.js's `middleware.ts` naming,
  and the library's only compatibility alias. Call `runProxyIfPathMatches` instead: the function is
  the same, and it works from `middleware.ts` and `proxy.ts` alike.

## [0.17.0] - 2026-10-23

### Added

- `Versioned`, `Keyed` and `IdempotencyKey` in `@isikk/core`: type-only brands, so a write that
  forgot its `etag` or its idempotency key fails to compile at the client method, rather than
  answering 428 at runtime. A client method opts in by taking `headers: WriteHeaders & Versioned`
  (and `& Keyed`). Nothing changes at runtime; the headers stay a plain record.
  - `useAPISubmit`'s call receives `Versioned` headers when the options carry `etag` - a string or
    `null`. `null` is the deliberate "no version, expect 428", so the brand means versioning was
    decided, not that `If-Match` is present. An `etag` that may be `undefined` gives unbranded
    headers, and the fix is `?? null`.
  - `useVersionedFormState`'s headers are always `Versioned`, and `Keyed` unless
    `idempotencyKey: false`.
  - `useValidatedFormState`'s key, and `useIdempotencyKey`'s `keyFor`, are an `IdempotencyKey`,
    still a string wherever one is taken.
- `anyVersion()` for `If-Match: *`, and `idempotencyKey(key)` for the `Idempotency-Key` header,
  in `@isikk/core`. `ifMatch` now answers a `Versioned` header, and `ifMatch('*')` still works.
- `headerFor(payload)` on `useIdempotencyKey`: the attempt's key as a `Keyed` header.

Every call site that compiles on 0.16 still compiles. The only new errors are at client methods
changed to require a brand.

## [0.16.0] - 2026-10-21

### Added

- Optimistic concurrency, for a server that versions rows with `ETag` / `If-Match` (isik's
  `PreconditionMixin`). Nothing existing changes shape: a form that does not use it is untouched.
  - `etagOf(response)`, `ifMatch(etag)`, `isPreconditionFailed(response)` and
    `isPreconditionRequired(response)` in `@isikk/core`.
  - `useVersionedFormState(schema, initialState, reporter, { etag, fromServer?, ... })`:
    `useValidatedFormState` for a versioned row. Its call takes `(value, headers)`, where
    `useValidatedFormState`'s takes `(value, key)`: the headers hold `Idempotency-Key` and
    `If-Match`, ready to spread into the client's own. `etag` is required. The form adopts each
    success's new token, and a 412 sets `conflict: { mine, theirs, current, etag }`, which
    `takeTheirs()` and `keepMine()` resolve. Also on `createSubmitHooks`.

    ```tsx
    // useValidatedFormState, unchanged
    submit((value, key) => api.POST('/orgs/', { body: value, headers: { 'Idempotency-Key': key } }), opts)
    // useVersionedFormState
    submit((value, headers) => api.PATCH('/orgs/{id}/', { params, body: value, headers }), opts)
    ```

  - `etag` on `useAPISubmit`'s submit options, sent as `If-Match` through a headers argument its
    call is now handed: `submit((headers) => api.DELETE(url, { headers }), { etag, ... })`. A call
    that takes no argument is unaffected.
  - A 412 reports `stale`, a `() => string` set on `useAPISubmit`, `useValidatedFormState`,
    `useVersionedFormState` or `createSubmitHooks` beside `throttled` and overridable per call, and
    calls `onStale({ current, etag })`. It never reaches `setFormErrors`.
  - A 428 reports `failure` and throws `PreconditionRequiredError`, with the form unlocked: a write
    sent without a token, or with a `*` the server refuses, is a bug in the client.
  - `onSuccess`'s outcome carries `etag`, the new version's token: the body's `etag` field, else
    the `ETag` header, else `null`.

## [0.15.0] - 2026-10-21

### Added

- `retryAfterOf(response)` in `@isikk/core`: how many seconds a response's `Retry-After` asks for,
  as delta-seconds or any of the three HTTP-date forms. `null` with no response, no header, or one
  that is neither form; never negative, and a date rounds up to the whole second.
- `throttled`, a `(seconds: number | null) => string`, on `useAPISubmit`, `useValidatedFormState`
  and `createSubmitHooks`' options, and on a submit's options to override it for one call. It is
  called when a 429 is reported, with `retryAfterOf` of the response, so it can translate in the
  current language. The default is English: `Too many requests. Try again in 30 seconds.`, or
  `Too many requests. Wait a moment and try again.` when the server named no wait.

### Changed

- **Breaking:** a 429 reports the `throttled` message, whatever its body says and under any
  envelope, and never reaches `setFormErrors`. It reported DRF's English throttle sentence, which
  could not be translated, or for allauth's 429, which often has no message, the call's `failure`.
- **Breaking:** `useAPISubmit` and `createSubmitHooks` take `{ envelope, throttled }` as their second
  argument, not the envelope itself: `createSubmitHooks(toast, allauthEnvelope)` is now
  `createSubmitHooks(toast, { envelope: allauthEnvelope })`.

### Fixed

- The allauth docs and comments said its 429s always carry their sentence in `errors`. They often
  carry none.

## [0.14.0] - 2026-10-09

### Added

- `allowedHosts` on `getRequestOrigin`'s options: strings (whole host, port included, ignoring
  case) or RegExps. A host outside the list throws. A deployment with no trusted proxy stripping
  `X-Forwarded-Host` should pass it, or any caller can name the host an absolute URL is built from.

### Changed

- **Breaking:** `useFilePaste` no longer returns `isLoading`. Validation is synchronous, so it was
  never observably `true`, and a spinner keyed on it never appeared.
- **Breaking:** `getFileAsString` rejects with the error `fs` raised instead of logging it and
  returning `'Error reading file: ...'` as the content, which a caller could not tell from the file
  and could send to a person, server path included.
- **Breaking:** `setCookie` throws for a value a cookie cannot carry as written (a `;`, `,`, space,
  `"`, `\`, or anything outside printable ASCII), rather than storing part of it: `a;b` stored `a`,
  and a value from user input could set `domain=`. `setCookie` and `removeCookie` also throw for a
  name that is not a token, or a `path` holding a `;` or a control character. Pass
  `{ encoded: true }` to `setCookie` to percent-encode the value, and the same option to `getCookie`
  to decode it. A session id, a JWT or base64 is unaffected.
- `toFormErrors` in `@isikk/core/drf` flattens a nested serializer's errors into dotted keys:
  `{address: {city: [...]}}` gives `address.city`, and a `many=True` serializer's
  `{items: [{}, {qty: [...]}]}` gives `items.1.qty`. They were dropped, and a refusal carrying only
  those reported the generic `failure`. In `useValidatedFormState` they join `non_field_errors`, as
  any field the form does not hold does.
- `commaSeparatedList`, `commaSeparatedIntList` and `commaSeparatedFloatList` read a variable set
  to nothing as `[]`, not `['']` or a thrown error. An unset one still goes through `missingDefault`.

### Fixed

- `getSafeRedirect` let `/\evil.com`, `/<tab>/evil.com` and `/<newline>/evil.com` through: browsers
  read `\` as `/` and strip tabs and newlines, so all three left the site. The URL parser now decides,
  and a path that passes is returned as given.
- `getRequestOrigin` read a chained proxy's comma list whole (`https://a.com, b.com`). It now takes
  the first item of `X-Forwarded-Host` and `X-Forwarded-Proto`.
- `useEffectAfterMount` ran the effect on mount under `<StrictMode>`, whose second development
  mount kept the ref from the first. The flag now resets on unmount.
- `useFilePaste` accepted a file typed exactly `image` under `image/*`, which `useFileDragDrop`
  did not. Both now read an accepted-types list through one matcher.

## [0.13.0] - 2026-10-05

### Added

- `@isikk/core/webauthn`: `createCredential` and `getCredential`, which take a server's WebAuthn
  options as JSON and answer the credential as the JSON it reads back - allauth's headless MFA
  included. The conversions are exported too, named after the platform's:
  `parseCreationOptionsFromJSON`, `parseRequestOptionsFromJSON` and `credentialToJSON`. Each prefers
  the browser's own WebAuthn Level 3 conversion and falls back to a base64url one. Plus
  `browserSupportsPasskeys()` and `inASecureContext()`, which tell "this browser cannot" apart from
  "serve this over https".
- `useBrowserSupportsPasskeys()` in `@isikk/core/hooks`: `browserSupportsPasskeys` for render,
  answering `true` on the server so hydration does not mismatch.
- `idempotencyKey: false` on `useValidatedFormState`'s submit options: the call takes the value
  alone and no key is minted, for a write that sends none.

### Fixed

- The default idempotency key no longer needs a secure context. `crypto.randomUUID` is missing on a
  page served over plain http behind a hostname or LAN IP, so `useValidatedFormState`'s `submit`
  threw before the request left. The default now builds a v4 UUID from `crypto.getRandomValues`
  there, and where neither exists throws an error naming `generateKey` and
  `react-native-get-random-values`.

## [0.12.0] - 2026-10-04

### Added

- `leavesOnSuccess` on `useAPISubmit`'s and `useValidatedFormState`'s submit options: for a form
  whose `onSuccess` navigates, `isSubmitting` stays set after the success and later submits are
  refused, so the old screen cannot send the write again while the next route loads.

### Fixed

- `useAPISubmit` refuses a submit made while another is in flight - it resolves to `false` without
  making the call. Before, two clicks in one frame both got through, because `isSubmitting` only
  disables a button once React commits.

## [0.11.0] - 2026-10-04

### Added

- `@isikk/core/testing`, with `expectUniqueAccessibleNames(container?, roles?)`: throws if two
  controls of the same role share an accessible name - the case that makes an exact
  `getByRole(role, { name })` query throw. Checks the interactive roles by default. Needs
  `@testing-library/dom` and `dom-accessibility-api`, both optional peer dependencies.
- `@isikk/core/allauth`: `toFormErrors`, `detailOf` and `allauthEnvelope`, readers for
  django-allauth's headless `{status, errors: [{message, code, param}]}` refusals.
- `ErrorEnvelope` in `@isikk/core/hooks`: `useAPISubmit(reporter, envelope?)` and
  `useValidatedFormState`'s `{ envelope }` option read another server's refusals. The default is
  still DRF's, so `useAPISubmit(toast, allauthEnvelope)` is how an allauth surface gets the server's
  own sentence instead of the generic `failure`.
- `createSubmitHooks(reporter, envelope?)` in `@isikk/core/hooks`: `useAPISubmit` and
  `useValidatedFormState` with the reporter (and envelope) already bound, so an app names its toast
  once rather than once per hook.
- [docs/naming.md](docs/naming.md): the naming rule every exported name follows.

### Changed

- `useValidatedFormState`'s fourth argument is typed `ValidatedFormStateOptions` - the idempotency
  options plus `envelope`.
- British spellings in comments and test names are now American, per the naming rule.

## [0.10.0] - 2026-10-02

### Changed

- **Breaking:** an acronym in a name is uppercase, except as its leading segment - as in
  `encodeURIComponent` and `toJSON`. Renamed, with no aliases left behind:
  - `useApiSubmit` -> `useAPISubmit` in `@isikk/core/hooks`
  - `ApiResult` -> `APIResult` in `@isikk/core/hooks`
  - `ApiSubmitOptions` -> `APISubmitOptions` in `@isikk/core/hooks`
  - `hexToHslTriplet` -> `hexToHSLTriplet` in `@isikk/core`
  - `guessImageMimeType` -> `guessImageMIMEType` in `@isikk/core`
  - `isImageMimeType` -> `isImageMIMEType` in `@isikk/core`

  Behavior is unchanged; a consumer's compiler names every call site on the bump.

## [0.9.0] - 2026-10-02

### Added

- `useIdempotencyKey(options?)` in `@isikk/core/hooks`: `keyFor(payload)` answers the same
  `Idempotency-Key` for as long as the payload is the same and a new one when it changes, and
  `used()` ends the attempt - so a resubmit after a lost response is the same attempt to the server.
  `generateKey` replaces `crypto.randomUUID()` where there is none, such as React Native.
- `useIdempotencyKeyOf(values, options?)` in `@isikk/core/hooks`: the same, read during render as
  `{ key, used }`.
- `useApiSubmit`'s `onSuccess` receives `{ replayed }` beside the result: whether the server answered
  with `Idempotent-Replayed: true`.
- `useValidatedFormState`'s `submit` hands the call an idempotency key as its second argument, keyed
  on the schema's output and spent on success. A fourth argument, `{ generateKey }`, is passed on.

## [0.8.1] - 2026-09-28

### Fixed

- `toFormErrors` no longer reads a refusal's `code` as a field. `{detail, code}` - DRF's sentence with
  its machine-readable code beside it - showed a person the word `not_authenticated` through
  `messagesOf`, and a 400 `ParseError` in that shape was handed to the form instead of reported. A
  `code` is skipped only beside a string `detail`, so a serializer's own `code` field still reports.

## [0.8.0] - 2026-09-27

### Added

- `toDate(value, unit)` in `@isikk/core`: reads a string, a `Date`, or a number whose unit is named -
  `'seconds'` for allauth's session and passkey payloads, `'milliseconds'` by default.
- `useIsMounted` in `@isikk/core/hooks`: a function that answers whether the component is still
  mounted when it is called. No DOM in it, so it works in React Native.
- `useApiSubmit(reporter)` in `@isikk/core/hooks`: a submitting flag, the call, and the refusal read
  as DRF writes it - a 400's fields into the form, another 4xx's `detail` reported, a 5xx or an
  unreached server reported as the caller's `failure`. The reporter is injected, and sonner's
  `toast` already fits it. `isSuccess` overrides what counts as success.
- `useValidatedFormState(schema, initialState, reporter)` in `@isikk/core/hooks`: `useFormState`
  with any Standard Schema validator, composed with `useApiSubmit` so the schema's and the server's
  field errors land in the same `formErrors`. A server error naming a field the form does not hold
  joins `non_field_errors`. The call receives the schema's output. `validate()` is synchronous
  and throws for a schema that answers asynchronously; `submit()` accepts either.

## [0.7.0] - 2026-09-19

### Added

- `@isikk/core/drf` with `toFormErrors`, `detailOf` and `messagesOf`: readers for the two shapes
  Django REST framework refuses in - `{field: [messages]}` for a 400 and `{detail: sentence}` for
  everything else. Pure functions with no peer dependencies, in their own entry point so the core
  stays framework-neutral.

## [0.6.0] - 2026-08-09

Absorbs everything tagged `0.5.0` below. **0.5.0 was never published**: its CI run failed on an
unrelated flaky property test (see Fixed), so the publish job skipped and the version number went
unused. Consumers go from `0.4.0` straight to `0.6.0`, and this entry is the whole of that jump.

### Added

- `@isikk/core/next/config` re-exports every caster (`string`, `integer`, `float`, `boolean`,
  the `commaSeparated*` variants and the `caster` factory), so a schema can be written without
  importing `@isikk/core/node`. Without this the documented usage pattern **could not build**:
  a schema has to live at a call site shared with client components and edge routes, but importing
  casters from `/node` pulls in that barrel's `contextLocal` (`async_hooks`) and `getFileAsString`
  (`fs`), which have no resolution in those bundles. The casters themselves are pure
  `(value: string) => T` factories and add no environment access to the browser build.

### Changed

- **Breaking:** `publicConfig`'s `globalKey` option is now required, and `options` with it. There
  is no default and nothing derived from `prefix` - the package no longer picks a name on any
  consuming app's `window`. Omitting it throws `ConfigError` naming what's missing.
  - The injected property lands in the app's global namespace, so the name belongs to the app.
    A package-chosen `__SOME_PACKAGE_CONFIG__` wrote this package's identity into every app that
    installed it.
  - A derived default was also a name two `publicConfig()` calls could agree on without either
    writing it down. Since the payload is injected non-writable, the second injection declines to
    overwrite the first, so that config read back as `undefined` in the browser while still
    resolving on the server. Requiring the name turns an invisible collision into two readable
    lines, and makes the 0.4.0 caveat about sharing a prefix moot - nothing about the browser
    payload derives from `prefix` any more.
  - Any non-empty string is accepted. Empty strings, and non-strings from callers without types,
    throw.
  - Migration: add `{ globalKey: '__YOUR_APP_CONFIG__' }` to every `publicConfig()` call. Existing
    0.4.0 callers relying on the derived name can pass their old key
    (`__ISIK_PUBLIC_CONFIG__`, or `__ISIK_PUBLIC_CONFIG__<PREFIX>__` when prefixed) to keep the
    emitted payload byte-identical.

### Fixed

- `tests/objects/index.test.ts` asserted `key in object` for the falsy branch of
  `setKeyValueToObjectIfValue`. `in` walks the prototype chain, so any key inherited from
  `Object.prototype` - `valueOf`, `toString`, `hasOwnProperty`, `__defineGetter__` - reported `true`
  on a fresh `{}` even though nothing had been set. Whether CI passed depended on whether the run's
  random seed produced one of those names with a falsy value; seed `1770714701` found
  `["valueOf", 0]` and took down the 0.5.0 release. Now asserts own-property presence, which is what
  the implementation actually promises, and the arbitrary no longer needs to filter
  `__proto__`/`constructor`/`prototype` out - they hold too. The implementation was always correct.
- Documented that `connection()` inside `PublicConfigScript` makes the _payload_ dynamic but does
  not cover a sibling component's synchronous `CONFIG` read, which still executes during the
  prerender pass. A route reading config in a server component needs
  `export const dynamic = 'force-dynamic'`; a route whose HTML depends on the server's environment
  is dynamic by definition. The 0.3.0 docs implied `PublicConfigScript` handled this for the whole
  route.
- Dependencies: `next` 16.2.12 -> 16.3.0, plus transitive `postcss` and `sharp`, clearing six
  high-severity advisories. Dev-only - none of these ship in `dist/`.

## [0.4.0] - 2026-08-09

### Added

- `publicConfig` takes a `globalKey` option, naming the `window` property the payload is injected
  under instead of always deriving it from `prefix`. Both halves resolve it through one shared
  function from the same options object - which lives at a single call site in the consuming app,
  since only the library import flips between builds - so the server and the browser cannot
  disagree about where the payload went. Any string is accepted (the key is emitted as an escaped
  literal and read with bracket notation); an empty one throws.

### Fixed

- Documented that two `publicConfig()` calls sharing a prefix also derive the same global key, so
  the second payload silently declines to overwrite the first and reads back as `undefined` in the
  browser while resolving correctly on the server. `globalKey` is the way to separate them. The
  0.3.0 docs claimed any number of same-kind calls could share a namespace, which was true of
  `config()` but not of `publicConfig()`.

## [0.3.0] - 2026-08-09

### Added

- `@isikk/core/next/config` (new entry point): `publicConfig(schema, options)` - the
  browser-visible sibling of `config()`, returning `{ CONFIG, PublicConfigScript }`. Same
  nested-caster schema and the same `prefix`/`sep` naming, but resolved **per request** and
  serialized into the document, so one image runs in every environment instead of the one
  `NEXT_PUBLIC_*` bakes its values into at build time.
  - Ships a server build and a browser build behind export conditions rather than a runtime
    branch. The browser build contains no `process.env` reference at all, so bundling the config
    module for the client cannot leak a server value whatever the schema says; `tests/build.test.ts`
    asserts that against the emitted file. `edge-light`/`worker`/`node` are declared above
    `browser`, since Next's edge compiler sets `browser` too and would otherwise resolve
    middleware to the browser build.
  - Resolution is deferred until something reads the config, so `next build` no longer needs the
    environment populated just to compile, and the injected global is read at access time rather
    than at chunk-evaluation time.
  - `PublicConfigScript` awaits `connection()` to force a runtime read, then injects via
    `useServerInsertedHTML` so the payload lands in `<head>` ahead of the App Router's own `async`
    chunk scripts. Takes an optional `nonce`. Under Cache Components it belongs inside a
    `<Suspense>` boundary.
  - The serialized payload escapes `<` and U+2028/U+2029, so a value containing `</script>`
    cannot break out of the tag and a value containing a line separator cannot produce a syntax
    error. The injected object is deep-frozen and non-writable.
- `@isikk/core/node` now also exports the `ConfigSchema`, `InferConfig` and `ConfigOptions`
  types, shared with `publicConfig`.

### Changed

- `config()` records its prefix as a server namespace and throws `ConfigError` when
  `publicConfig()` has claimed an overlapping one (identical, or nested at a separator boundary).
  Any number of same-kind calls may share a namespace - only a server/public overlap is a
  conflict, which is what stops a key pasted into a public schema by mistake from resolving to a
  real secret. Best-effort: the check only fires when both calls are evaluated in the same
  process.
- CI builds before running tests, so the build-output assertions in `tests/build.test.ts` have
  something to assert against. `npm test` now expects `dist/` to exist - run `npm run build`
  first after a fresh clone.

## [0.2.0] - 2026-08-03

### Added

- `src/colors`: Tailwind color scale generation.
  - `generateTailwindColorScale` derives a Tailwind-style `50`-`950` shade scale from a single
    base hex color (treated as `500`), mixing towards white/black in RGB space - no external
    color library dependency. Accepts hex with or without a leading `#`, and 3-digit shorthand;
    throws on invalid input.
  - `generateNamedTailwindColorScale` - same scale, with each shade key prefixed by name
    (`${name}${shade}`) so multiple palettes can be spread into one flat theme object.
  - `hexToHslTriplet` formats a hex color as the `"H S% L%"` triplet shadcn/Tailwind CSS-variable
    themes expect (`--primary: 240 5.9% 10%;`, consumed as `hsl(var(--primary))`).
- `src/next/middleware`: `stripEmptyQueryParams` - redirects to a copy of the request's URL with
  empty-string query params removed, preserving repeated keys (rebuilds `URLSearchParams`
  directly rather than round-tripping through a plain object, which would collapse repeats).
- `@isikk/core/next/request` (new entry point): `getSafeRedirect` (validates a same-origin
  relative redirect target) and `getRequestOrigin` (resolves the true external origin from
  `X-Forwarded-*` headers, with an injectable `isLocalDevHost` predicate).
- `@isikk/core/next/session` (new entry point): `createSessionGuards(fetchSession, options)`
  builds a `requireSession`/`redirectIfPresent` guard pair around a single `cache()`-memoized
  session fetch.
- Root `cookies` module: `setCookie`/`removeCookie` (browser, via `document.cookie`), alongside
  the existing `getCookie`.
- `docs/next/middleware.md`: note on preferring Next's static `config.matcher` over
  `runProxyIfPathMatches` when the exemption doesn't need to be dynamic.

## [0.1.0] - 2026-07-26

### Added

- Initial release of `@isikk/core`.
- `src/types`, `src/strings`, `src/dates`: `getKeys`/`RecursivePartial`/`RecursiveRecord`/
  `forcedType`, `slugify`, `formattedDate` and friends built on `date-fns`.
- `src/arrays`: `notNone` (null/undefined predicate) and `allCombinations` (non-empty powerset,
  grouped by size).
- `src/functions`: `withAttributes`, `makeCallable`, `getLazyValue`/`getLazyValueAsync`,
  `suppress`, `preventDefault`, `isPathMatched`, `raises`, `cloned`, `enabledIf`,
  `transformExceptions`.
- `src/objects`: `checkRequiredKeys`, `requireExclusiveKeys`, `setKeyValueToObjectIfValue`.
- `src/files`, `src/cookies`, `src/console`: browser file/image helpers, `document.cookie` read
  (`getCookie`), `createConsoleDebugSwitch`.
- `src/hooks` (`@isikk/core/hooks`): `useElementAttributes`, `useFormState`,
  `useEffectAfterMount`, `useFilePaste`, `useFileDragDrop`.
- `src/node` (`@isikk/core/node`): `getFileAsString`, `contextLocal`, `config()` + casters.
- `src/next/middleware`, `src/next/cookies`: `runProxyIfPathMatches` and the
  `setCookie`/`getCookie`/`removeCookie` Server Actions.
- Test suite (Vitest 4 + `@fast-check/vitest` property tests) with coverage thresholds hard-set
  to 100%, tsup dual ESM/CJS build, ESLint 9 + Prettier, docs mirroring `src/` layout, and CI
  (tests on push/PR, npm publish via OIDC trusted publishing on version bumps).
