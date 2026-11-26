# http

## retryAfterOf

How many seconds a response asks the client to wait, read from its `Retry-After` header. `useAPISubmit` hands this to its `throttled` message on a 429 (see [hooks.md](hooks.md#useapisubmit)).

```typescript
import { retryAfterOf } from '@isikk/core'

retryAfterOf(response) // Retry-After: 120 -> 120
retryAfterOf(response) // Retry-After: Wed, 21 Oct 2026 07:28:00 GMT -> seconds until then
retryAfterOf(response) // no Retry-After -> null
```

- Takes anything with `headers` - a `Response`, openapi-fetch's `result.response` - or `null`/`undefined`, which reads as no header.
- Both forms of the header: delta-seconds, and an HTTP-date in any of the three forms RFC 9110 has a client accept (`Sun, 06 Nov 1994 08:49:37 GMT`, `Sunday, 06-Nov-94 08:49:37 GMT`, `Sun Nov  6 08:49:37 1994`).
- Never negative: a date already past reads as `0`. A date is rounded up to whole seconds, so waiting the answer is always enough.
- `null` for a value that is neither form - `-1`, `1.5`, `soon`. The date forms are matched exactly rather than handed to `Date.parse`, which reads `1.5` as a day in 2001.

## etagOf

A response's `ETag`, exactly as sent - quotes and any `W/` kept - so it goes back into `If-Match` unchanged. `null` with no response or no header.

```typescript
import { etagOf } from '@isikk/core'

etagOf(response) // ETag: "3f2a" -> '"3f2a"'
```

- Prefer a body field where the server sends one - isik's `etag`. Compression can weaken the header to `W/"..."`, and a cross-origin page can read the header only if the server lists `ETag` in `Access-Control-Expose-Headers`.

## ifMatch

The `If-Match` header for a write, to spread into a client's headers:

```typescript
import { ifMatch } from '@isikk/core'

api.PATCH('/notes/{id}/', { params, body, headers: ifMatch(note.etag) })
ifMatch('*') // { 'If-Match': '*' } - overwrite whatever is there
```

- The tag is sent as given. An empty string throws a `TypeError`: it matches nothing, and is always a token that was never loaded.
- The result is branded [`Versioned`](#versioned--keyed--idempotencykey), for a client method that requires it.
- `useAPISubmit` and `useVersionedFormState` build this header themselves from an `etag` option (see [hooks.md](hooks.md#optimistic-concurrency)).
- Send `'*'` only when a person chose to overwrite. A server may refuse it with a 428. `anyVersion()` says so by name.

## anyVersion

`{ 'If-Match': '*' }`, branded `Versioned` - write over whatever version is there. Its own name so an overwrite is a choice someone can find; `ifMatch('*')` still works.

## idempotencyKey

`{ 'Idempotency-Key': key }`, branded `Keyed`, to spread into a client's headers. An empty key throws a `TypeError`. `useIdempotencyKey`'s `headerFor(payload)` builds it from the attempt's key.

## Versioned / Keyed / IdempotencyKey

Type-only marks, nothing at runtime. `Versioned` is on headers whose write decided its version - from `ifMatch`, `anyVersion`, or a submit given an `etag`, `null` included. `Keyed` is on headers carrying a key the hooks or `idempotencyKey` made. `IdempotencyKey` is `string & Keyed`. A client method that takes `headers: WriteHeaders & Versioned & Keyed` refuses headers built without them at compile time. See [hooks.md](hooks.md#branded-headers).

The marks are `unique symbol`s, so `@isikk/core` must resolve to **one physical install**. Two
copies of the same version still declare two different symbols, and TypeScript then reports
`Property '[versioned]' is missing in type ... but required in type 'Versioned'`, which points away
from the real cause. In a workspace monorepo, `npm install <file>.tgz -w <workspace>` can leave a
nested `node_modules/@isikk/core` beside the hoisted one. To fix it, delete the nested copy and
run `npm install` again, or check with `npm ls @isikk/core` that only one copy resolves. The trap
also runs in reverse. After swapping a trial's `file:` tarball for a published version, `npm install`
may keep the old lockfile entry, because the version it sees already satisfies the range, and
nothing fails until the file is gone. Check that `resolved` for `@isikk/core` in the lockfile is a
registry URL, not a path.

## freshIdempotencyKey

A new `Idempotency-Key` header, for a write made outside React (in React, `useIdempotencyKey`). One per attempt the person makes - keep it for that attempt's retries rather than calling this again. `freshIdempotencyKey(generate)` takes its own generator; the default is a v4 UUID from `crypto.randomUUID`, or from `crypto.getRandomValues` where that is missing. React Native has neither until a polyfill is installed - `expo-crypto` - and without one the call throws, naming it.

```typescript
import { freshIdempotencyKey } from '@isikk/core'

await api.tanks.create(body, { headers: freshIdempotencyKey() })
```

## isPreconditionFailed / isPreconditionRequired

Whether a response is a 412 (the `If-Match` sent names a version someone else has replaced) or a 428 (the server needs an `If-Match` and none was sent). Both answer `false` with no response.

## readConflict

Reads a 412 as isik writes it - `{current: <the row as a retrieve answers it>}` - into `{ current, etag }`: the server's version, and the token naming it, from `current.etag`, else the `ETag` header, else `null`. `current` is `undefined` when the body carries none.

It is the default `ConflictReader`, `(body, response) => { current, etag }`, for the submit hooks' `conflictOf` ([hooks.md](hooks.md#useapisubmit)) and sync's `createRestPush` ([sync.md](sync.md)). A server that answers 412 its own way passes its own:

```typescript
// the row as the whole body, its version in a header
const conflictOf: ConflictReader = (body, response) => ({
  current: body,
  etag: response?.headers.get('X-Version') ?? null,
})
```

## createDjangoFetch

A `fetch` for a Django API, to hand a typed client such as openapi-fetch. It sends the CSRF token in the header Django reads, forwards the session cookie from the server, and keeps the headers of a `Request` it is given - openapi-fetch hands its fetch a `Request`, whose own headers a plain `fetch(request, init)` would replace with init's.

```typescript
import { createDjangoFetch, nameFetchFailures } from '@isikk/core'

import createClient from 'openapi-fetch'

// In the browser
const api = createClient<paths>({ baseUrl, fetch: createDjangoFetch({ baseUrl, primeUrl: `${baseUrl}/csrf/` }) })

// In a Server Component: the incoming request's cookies, forwarded
const cookieHeader = (await headers()).get('cookie') ?? undefined
const serverApi = createClient<paths>({
  baseUrl,
  fetch: createDjangoFetch({ baseUrl, cookieHeader, baseFetch: nameFetchFailures() }),
})
```

- **Only to the API.** The `Cookie` header, the CSRF token and `credentials` go only to `baseUrl`'s origin. A request this fetch makes anywhere else carries none of them. `forwardTo: ['https://auth.example.com']` names other origins instead, and `forwardTo: 'any'` turns the check off. A relative URL is resolved against the page, so on the server, where there is none, it is never trusted.
- **Correlation.** On the server, `correlationId` is the incoming request's id, read from its
  headers just as the cookies are: `createDjangoFetch({ baseUrl, cookieHeader, correlationId })`.
  It's sent to the API as `X-Request-Id` (`correlationHeader` renames it) on every trusted request
  that doesn't name its own, so a render and the API calls it causes share one id, even when the
  server reaches Django directly rather than through the edge. It's a hint for grouping: isik
  records each request under an id it mints itself. isik accepts a UUID only (hyphenated, or 32 hex
  digits, as nginx's `$request_id` is) and silently replaces anything else with its own id, so pass
  the incoming id through unchanged rather than making one up.
- **CSRF.** The token is read from the `csrftoken` cookie - `document.cookie` in the browser, `cookieHeader` on the server - and sent as `X-CSRFToken`. Both names are options: `csrfCookieName`, `csrfHeaderName`.
- **Priming.** With `primeUrl`, an unsafe request (anything but GET, HEAD, OPTIONS, TRACE) made in the browser while the CSRF cookie is missing first GETs `primeUrl` - a view with Django's `ensure_csrf_cookie`. Requests made together share that one GET. A prime that fails lets the request go ahead and be refused as it would have been. It never primes on the server, or on every call.
- `credentials` defaults to `'include'` on trusted requests; an untrusted one keeps whatever the caller passed.
- `baseFetch` defaults to the global `fetch`, looked up at call time - so there is no unbound `fetch` to throw "Illegal invocation".
- Nothing goes into a request body: the token travels as a header.

## nameFetchFailures

Wraps a fetch so a network failure names the call that failed. undici's own `fetch failed` carries only its own frames, so Next's error digest reads every network failure alike without it.

Only a network failure is named: fetch reports one as a `TypeError`. Every other error is rethrown as it is - an abort, an app's own error, and the errors a framework throws for control flow. Next's `redirect()`, `notFound()` and `forbidden()` work only while their error keeps its identity, so a fetch wrapper that redirects (an auto-logout, say) still redirects when it is wrapped in turn. `isFailure: (error) => boolean` says otherwise.

```typescript
import { nameFetchFailures } from '@isikk/core'

const named = nameFetchFailures() // or nameFetchFailures(someFetch)
await named('https://api.example.com/v0/orders/?token=x', { method: 'POST' })
// Error: fetch failed: POST https://api.example.com/v0/orders/ (ECONNREFUSED), the original on `cause`
```

- The query string and fragment are left out by default - a query can carry a token, and the message lands in logs and error digests. `{ includeQuery: true }` keeps them.
- The code in parentheses is the underlying error's `cause.code`, when there is one.
- A response, any status, passes through untouched.
- With no fetch given it wraps the global `fetch`, looked up at call time like `createDjangoFetch`'s default - so no `fetch.bind(globalThis)` guard, and a fake installed later in a test is the one called. To pass options alone: `nameFetchFailures(undefined, { includeQuery: true })`.
