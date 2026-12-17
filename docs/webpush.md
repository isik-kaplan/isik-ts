# Web Push (`@isikk/core/webpush`)

The browser half of isik's web push (isik 0.71.0 and later). These helpers manage the push
subscription and turn it into the body isik's `POST /devices/` takes. The app keeps the requests,
its service worker, the permission prompt (which must come from a user gesture) and its UI.

```ts
import { renewWebPush, subscribeWebPush, unsubscribeWebPush, webPushState } from '@isikk/core/webpush'

const worker = await navigator.serviceWorker.getRegistration('/')

// The settings toggle, from a click:
if ((await Notification.requestPermission()) === 'granted') {
  const registration = await navigator.serviceWorker.register('/push-sw.js')
  await api.registerDevice(await subscribeWebPush(registration, key))
}

// At every signed-in start: register again (isik upserts it), or follow a key the server rotated or dropped.
const device = await renewWebPush(worker, key)
if (device) await api.registerDevice(device)

// Before signing out, so the next person here doesn't get this one's pushes:
const token = await unsubscribeWebPush(worker)
if (token) await api.forgetDevice({ platform: 'web', token })
```

- `webPushSupported()`: whether the browser has a service worker, `PushManager` and `Notification`.
  It's false during server rendering.
- `webPushState(registration)`: `'unsupported'`, `'blocked'` (refused in the browser's own
  settings), `'on'` or `'off'`.
- `subscribeWebPush(registration, key)` subscribes under the server's VAPID public key, given as
  base64url with or without padding, and resolves the device body `{ platform: 'web', token, p256dh, auth }`.
  An existing subscription under the same key is kept. One under another key is ended first, because the
  push service would refuse it. It rejects on any failure, including `NotAllowedError` when notifications
  aren't granted.
- `renewWebPush(registration, key)` is for every start. When the browser isn't subscribed it resolves
  `null` and never prompts. A `null` key (web push turned off on the server) ends the subscription.
  Otherwise it resolves the body to register again, resubscribing first if the key changed.
- `unsubscribeWebPush(registration)` ends the subscription and resolves its endpoint, which is the
  device's `token`, or `null` when there was none.
- `webPushDevice(subscription)` converts a subscription to the body, as a service worker's
  `pushsubscriptionchange` handler needs. It throws a `TypeError` on a subscription missing its
  endpoint or keys, rather than send empty ones.

Every function that takes `registration` also accepts `undefined`, which is what `getRegistration()`
resolves to when no worker is registered.

## The server's side

- `POST /devices/` upserts on `(platform, token)`, answers 201 every time and needs no
  `Idempotency-Key`, so posting on every start is the intended use. A malformed body gets a 400 with
  `device_refused`.
- From isik 0.72.0, `GET /devices/web-push-key/` returns `{ "vapid_public_key": string | null }`, `null`
  when web push isn't configured. `POST /devices/forget/` with `{ platform, token }` answers 204 whether
  or not the device existed. Before 0.72.0, find the device by token in `GET /devices/` and
  `DELETE /devices/{id}/` it.
