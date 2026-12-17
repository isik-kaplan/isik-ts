// Web Push in the browser, as isik's devices API takes it: the subscription, its key and the device body.
// No requests, no service worker and no permission prompt: those are the app's.
import { fromBase64URL, toBase64URL } from '../base64url'

/** The body for isik's `POST /devices/`: an upsert on `(platform, token)`. */
export interface WebPushDevice {
  platform: 'web'
  /** The subscription's endpoint. */
  token: string
  p256dh: string
  auth: string
}

/** Where this browser stands: no Web Push, refused in the browser's own settings, or (un)subscribed. */
export type WebPushState = 'unsupported' | 'blocked' | 'off' | 'on'

/** Whether this browser has Web Push: a service worker, `PushManager` and `Notification`. */
export function webPushSupported(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    'serviceWorker' in navigator &&
    typeof PushManager !== 'undefined' &&
    typeof Notification !== 'undefined'
  )
}

/** Where this browser stands, with `registration` the service worker's (`undefined` when none is registered). */
export async function webPushState(registration: ServiceWorkerRegistration | null | undefined): Promise<WebPushState> {
  if (!webPushSupported()) return 'unsupported'
  if (Notification.permission === 'denied') return 'blocked'
  return (await registration?.pushManager.getSubscription()) ? 'on' : 'off'
}

/** A subscription as isik's device body. Throws a TypeError on one without its keys, rather than send empty ones. */
export function webPushDevice(subscription: PushSubscription): WebPushDevice {
  const { endpoint, keys } = subscription.toJSON()
  if (!endpoint || !keys?.p256dh || !keys.auth) {
    throw new TypeError('webPushDevice: the subscription has no endpoint, p256dh or auth')
  }
  return { platform: 'web', token: endpoint, p256dh: keys.p256dh, auth: keys.auth }
}

const keyOf = (subscription: PushSubscription) => {
  const key = subscription.options.applicationServerKey
  return key ? toBase64URL(key) : null
}

/**
 * Subscribes `registration` with the server's VAPID public key (base64url), and resolves its device body.
 * A subscription under the same key is kept; one under another key is ended first, as the push service
 * would refuse it. Call it once the person granted notifications: a browser without that permission
 * rejects with `NotAllowedError`.
 */
export async function subscribeWebPush(registration: ServiceWorkerRegistration, key: string): Promise<WebPushDevice> {
  const wanted = toBase64URL(fromBase64URL(key))
  const current = await registration.pushManager.getSubscription()
  if (current && keyOf(current) === wanted) return webPushDevice(current)
  await current?.unsubscribe()
  return webPushDevice(await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key }))
}

/**
 * At each signed-in start, for a browser already subscribed: its device body to register again, under
 * `key` - resubscribed when the key changed. Without a subscription it does nothing, so it never asks
 * the person anything; with `key` null (Web Push turned off on the server) it ends the subscription.
 * Resolves null when there is nothing to register.
 */
export async function renewWebPush(
  registration: ServiceWorkerRegistration | null | undefined,
  key: string | null
): Promise<WebPushDevice | null> {
  if (!webPushSupported() || !registration) return null
  const current = await registration.pushManager.getSubscription()
  if (!current) return null
  if (key === null) {
    await current.unsubscribe()
    return null
  }
  return subscribeWebPush(registration, key)
}

/**
 * Ends `registration`'s subscription, resolving the endpoint it had - the device's `token`, to remove it
 * from the server - or null when it had none.
 */
export async function unsubscribeWebPush(
  registration: ServiceWorkerRegistration | null | undefined
): Promise<string | null> {
  const current = (await registration?.pushManager.getSubscription()) ?? null
  if (!current) return null
  await current.unsubscribe()
  return current.endpoint
}
