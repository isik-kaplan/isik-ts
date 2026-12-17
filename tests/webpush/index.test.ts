// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  renewWebPush,
  subscribeWebPush,
  unsubscribeWebPush,
  webPushDevice,
  webPushState,
  webPushSupported,
} from '../../src/webpush'

// A VAPID public key, base64url, and the same bytes padded and in standard base64.
const KEY = 'BOr1bWl0Z_P-ZXJzaW9uAA'
const KEY_PADDED = 'BOr1bWl0Z/P+ZXJzaW9uAA=='
const OTHER = 'AQID'

const bytes = (key: string) =>
  Uint8Array.from(atob(key.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0)).buffer

let endpoints = 0

/** A push subscription under `key`, as a browser hands it out. */
function subscription(key: string | null, keys: Record<string, string> | undefined = { p256dh: 'p', auth: 'a' }) {
  const endpoint = `https://push.example/${++endpoints}`
  return {
    endpoint,
    options: { applicationServerKey: key === null ? null : bytes(key), userVisibleOnly: true },
    toJSON: () => ({ endpoint, keys }),
    unsubscribe: vi.fn(async () => true),
  } as unknown as PushSubscription & { unsubscribe: ReturnType<typeof vi.fn> }
}

/** A service worker registration whose push manager holds `current`. */
function registration(current: PushSubscription | null) {
  const pushManager = {
    getSubscription: vi.fn(async () => current),
    subscribe: vi.fn(async (options: PushSubscriptionOptionsInit) => {
      current = subscription(options.applicationServerKey as string)
      return current
    }),
  }
  return { pushManager } as unknown as ServiceWorkerRegistration & { pushManager: typeof pushManager }
}

beforeEach(() => {
  vi.stubGlobal('PushManager', class {})
  vi.stubGlobal('Notification', { permission: 'default' })
  Object.defineProperty(navigator, 'serviceWorker', { value: {}, configurable: true })
})

afterEach(() => {
  vi.unstubAllGlobals()
  delete (navigator as { serviceWorker?: unknown }).serviceWorker
})

describe('webPushSupported', () => {
  it('needs a service worker, PushManager and Notification', () => {
    expect(webPushSupported()).toBe(true)
    vi.stubGlobal('Notification', undefined)
    expect(webPushSupported()).toBe(false)
    vi.stubGlobal('Notification', { permission: 'default' })
    vi.stubGlobal('PushManager', undefined)
    expect(webPushSupported()).toBe(false)
    vi.stubGlobal('PushManager', class {})
    delete (navigator as { serviceWorker?: unknown }).serviceWorker
    expect(webPushSupported()).toBe(false)
  })

  it('is false where there is no navigator, as in server rendering', () => {
    vi.stubGlobal('navigator', undefined)
    expect(webPushSupported()).toBe(false)
  })
})

describe('webPushState', () => {
  it('is on with a subscription and off without one, or without a worker', async () => {
    expect(await webPushState(registration(subscription(KEY)))).toBe('on')
    expect(await webPushState(registration(null))).toBe('off')
    expect(await webPushState(undefined)).toBe('off')
  })

  it('is blocked when the person refused in the browser, and unsupported without Web Push', async () => {
    vi.stubGlobal('Notification', { permission: 'denied' })
    expect(await webPushState(registration(subscription(KEY)))).toBe('blocked')
    vi.stubGlobal('PushManager', undefined)
    expect(await webPushState(registration(subscription(KEY)))).toBe('unsupported')
  })
})

describe('webPushDevice', () => {
  it("is isik's device body", () => {
    const subscribed = subscription(KEY)
    expect(webPushDevice(subscribed)).toStrictEqual({
      platform: 'web',
      token: subscribed.endpoint,
      p256dh: 'p',
      auth: 'a',
    })
  })

  it('refuses a subscription without its keys', () => {
    const message = 'webPushDevice: the subscription has no endpoint, p256dh or auth'
    expect(() => webPushDevice(subscription(KEY, {}))).toThrow(new TypeError(message))
    const keyless = { ...subscription(KEY), toJSON: () => ({ endpoint: 'https://push.example/x' }) } as PushSubscription
    expect(() => webPushDevice(keyless)).toThrow(message)
    expect(() => webPushDevice(subscription(KEY, { auth: 'a' }))).toThrow(message)
    expect(() => webPushDevice(subscription(KEY, { p256dh: 'p' }))).toThrow(message)
    const bare = { ...subscription(KEY), toJSON: () => ({ keys: { p256dh: 'p', auth: 'a' } }) } as PushSubscription
    expect(() => webPushDevice(bare)).toThrow(message)
  })
})

describe('subscribeWebPush', () => {
  it('subscribes, visible only, under the key', async () => {
    const worker = registration(null)
    const device = await subscribeWebPush(worker, KEY)
    expect(worker.pushManager.subscribe).toHaveBeenCalledWith({ userVisibleOnly: true, applicationServerKey: KEY })
    expect(device).toMatchObject({ platform: 'web', token: expect.stringMatching(/^https:\/\/push.example\//) })
  })

  it('keeps a subscription under the same key, however the key is written', async () => {
    const current = subscription(KEY)
    const worker = registration(current)
    expect((await subscribeWebPush(worker, KEY_PADDED)).token).toBe(current.endpoint)
    expect(worker.pushManager.subscribe).not.toHaveBeenCalled()
    expect(current.unsubscribe).not.toHaveBeenCalled()
  })

  it('ends a subscription under another key, or under none, before subscribing', async () => {
    for (const old of [subscription(OTHER), subscription(null)]) {
      const worker = registration(old)
      const device = await subscribeWebPush(worker, KEY)
      expect(old.unsubscribe).toHaveBeenCalledOnce()
      expect(worker.pushManager.subscribe).toHaveBeenCalledOnce()
      expect(device.token).not.toBe(old.endpoint)
    }
  })
})

describe('renewWebPush', () => {
  it('does nothing for a browser not subscribed, so it never asks the person', async () => {
    const worker = registration(null)
    expect(await renewWebPush(worker, KEY)).toBeNull()
    expect(worker.pushManager.subscribe).not.toHaveBeenCalled()
    expect(await renewWebPush(undefined, KEY)).toBeNull()
    vi.stubGlobal('PushManager', undefined)
    expect(await renewWebPush(registration(subscription(KEY)), KEY)).toBeNull()
  })

  it('gives the same body back under the same key, and resubscribes under a new one', async () => {
    const current = subscription(KEY)
    expect((await renewWebPush(registration(current), KEY))?.token).toBe(current.endpoint)
    const worker = registration(current)
    const renewed = await renewWebPush(worker, OTHER)
    expect(current.unsubscribe).toHaveBeenCalledOnce()
    expect(worker.pushManager.subscribe).toHaveBeenCalledWith({ userVisibleOnly: true, applicationServerKey: OTHER })
    expect(renewed?.token).not.toBe(current.endpoint)
  })

  it('ends the subscription when the server turned Web Push off', async () => {
    const current = subscription(KEY)
    const worker = registration(current)
    expect(await renewWebPush(worker, null)).toBeNull()
    expect(current.unsubscribe).toHaveBeenCalledOnce()
    expect(worker.pushManager.subscribe).not.toHaveBeenCalled()
  })
})

describe('unsubscribeWebPush', () => {
  it('ends the subscription and resolves its endpoint', async () => {
    const current = subscription(KEY)
    expect(await unsubscribeWebPush(registration(current))).toBe(current.endpoint)
    expect(current.unsubscribe).toHaveBeenCalledOnce()
  })

  it('resolves null without a subscription or a worker', async () => {
    expect(await unsubscribeWebPush(registration(null))).toBeNull()
    expect(await unsubscribeWebPush(undefined)).toBeNull()
  })
})
