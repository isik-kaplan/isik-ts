import { describe, expect, it, vi } from 'vitest'

import * as purchases from '../../src/purchases'
import {
  type Offer,
  PurchasesNotConfigured,
  type PurchasesProvider,
  type RevenueCatSdk,
  featuresFor,
  revenueCatProvider,
  unlockAfterPurchase,
} from '../../src/purchases'

const monthly = { product: { priceString: '€4.99', price: 4.99, pricePerMonthString: '€4.99' } }
const annual = { product: { priceString: '€39.99', price: 39.99, pricePerMonthString: '€3.33' } }

function sdk(overrides: Partial<RevenueCatSdk> = {}) {
  const info = { entitlements: { active: { pro: {}, extra: {} } } }
  return {
    configure: vi.fn(),
    logIn: vi.fn(async () => ({})),
    getOfferings: vi.fn(async () => ({ current: { monthly, annual } })),
    purchasePackage: vi.fn(async () => ({})),
    restorePurchases: vi.fn(async () => info),
    getCustomerInfo: vi.fn(async () => info),
    showManageSubscriptions: vi.fn(async () => undefined),
    ...overrides,
  } satisfies RevenueCatSdk
}

const keys = { ios: 'appl_key', android: 'goog_key' }

describe('the entry point', () => {
  it('exports the provider, the mapper and the unlock helper', () => {
    expect(Object.keys(purchases).sort()).toEqual([
      'PurchasesNotConfigured',
      'featuresFor',
      'revenueCatProvider',
      'unlockAfterPurchase',
    ])
  })
})

describe('revenueCatProvider', () => {
  it('configures with the platform key, logs a new account in, and leaves the same one alone', async () => {
    for (const [platform, key] of [
      ['ios', 'appl_key'],
      ['android', 'goog_key'],
    ]) {
      const store = sdk()
      const provider = revenueCatProvider({ sdk: store, platform, keys })
      expect(await provider.configure('7')).toBe(true)
      expect(await provider.configure('7')).toBe(true)
      expect(await provider.configure('8')).toBe(true)
      expect(store.configure).toHaveBeenCalledExactlyOnceWith({ apiKey: key, appUserID: '7' })
      expect(store.logIn).toHaveBeenCalledExactlyOnceWith('8')
    }
  })

  it('answers false and sells nothing without a key for the platform', async () => {
    for (const [platform, given] of [
      ['ios', { android: 'goog_key' }],
      ['android', { ios: 'appl_key' }],
      ['web', keys],
      ['toString', keys],
      ['ios', { ios: '' }],
    ] as const) {
      const store = sdk()
      const provider = revenueCatProvider({ sdk: store, platform, keys: given })
      expect(await provider.configure('7')).toBe(false)
      expect(store.configure).not.toHaveBeenCalled()
      await expect(provider.offers()).rejects.toThrow(PurchasesNotConfigured)
    }
  })

  it('refuses every call before configure', async () => {
    const store = sdk()
    const provider = revenueCatProvider({ sdk: store, platform: 'ios', keys })
    const offer: Offer = { period: 'monthly', price: '', amount: 0, perMonth: null, pack: monthly }
    for (const call of [
      () => provider.offers(),
      () => provider.buy(offer),
      () => provider.restore(),
      () => provider.manage(),
      () => provider.activeEntitlements(),
    ]) {
      const error = await call().catch((thrown: unknown) => thrown)
      expect(error).toBeInstanceOf(PurchasesNotConfigured)
      expect(error).toMatchObject({
        name: 'PurchasesNotConfigured',
        message:
          'purchases: the provider is not configured: call configure(appUserId) first, and check it answered true',
      })
    }
    expect(store.purchasePackage).not.toHaveBeenCalled()
  })

  async function configured(overrides: Partial<RevenueCatSdk> = {}) {
    const store = sdk(overrides)
    const provider = revenueCatProvider({ sdk: store, platform: 'ios', keys })
    await provider.configure('7')
    return { store, provider }
  }

  it('lists the current offering, monthly first, at the store prices', async () => {
    const { provider } = await configured()
    expect(await provider.offers()).toEqual([
      { period: 'monthly', price: '€4.99', amount: 4.99, perMonth: null, pack: monthly },
      { period: 'yearly', price: '€39.99', amount: 39.99, perMonth: '€3.33', pack: annual },
    ])
  })

  it('lists what exists, and nothing without a current offering', async () => {
    const bare = { product: { priceString: '€30', price: 30 } }
    const only = await configured({ getOfferings: async () => ({ current: { monthly: null, annual: bare } }) })
    expect(await only.provider.offers()).toEqual([
      { period: 'yearly', price: '€30', amount: 30, perMonth: null, pack: bare },
    ])
    const none = await configured({ getOfferings: async () => ({ current: null }) })
    expect(await none.provider.offers()).toEqual([])
  })

  it('buys the offer package and tells bought, cancelled and failed apart', async () => {
    const { store, provider } = await configured()
    const [offer] = await provider.offers()
    expect(await provider.buy(offer!)).toBe('bought')
    expect(store.purchasePackage).toHaveBeenCalledExactlyOnceWith(monthly)
    for (const [thrown, outcome] of [
      [{ userCancelled: true }, 'cancelled'],
      [{ userCancelled: false }, 'failed'],
      [{ userCancelled: 'yes' }, 'failed'],
      [new Error('network'), 'failed'],
      [null, 'failed'],
    ] as const) {
      vi.mocked(store.purchasePackage).mockRejectedValueOnce(thrown)
      expect(await provider.buy(offer!)).toBe(outcome)
    }
  })

  it('restores, manages and reads the active entitlements', async () => {
    const { store, provider } = await configured()
    expect(await provider.restore()).toEqual(['pro', 'extra'])
    expect(await provider.activeEntitlements()).toEqual(['pro', 'extra'])
    await provider.manage()
    expect(store.showManageSubscriptions).toHaveBeenCalledOnce()
    expect(store.restorePurchases).toHaveBeenCalledOnce()
    expect(store.getCustomerInfo).toHaveBeenCalledOnce()
  })
})

describe('featuresFor', () => {
  it('maps entitlements by the backend setting, each feature once, ignoring the unknown', () => {
    expect(featuresFor(['pro', 'gone', 'team', 'pro'], { pro: 'pro', team: 'pro', old: 'legacy' })).toEqual(['pro'])
    expect(featuresFor(['full_sky', 'pro'], { pro: 'pro', full_sky: 'sky' })).toEqual(['sky', 'pro'])
    expect(featuresFor(['toString', 'constructor'], {})).toEqual([])
    expect(featuresFor([], { pro: 'pro' })).toEqual([])
  })
})

describe('unlockAfterPurchase', () => {
  function provider(entitlements: string[]): PurchasesProvider {
    const refuse = async () => {
      throw new Error('unused')
    }
    return {
      configure: refuse,
      offers: refuse,
      buy: refuse,
      restore: refuse,
      manage: refuse,
      activeEntitlements: async () => entitlements,
    }
  }

  function run(answers: Array<string[] | Error>, options: { attempts?: number; delay?: number } = {}) {
    const seen: string[][] = []
    const waits: number[] = []
    const fetchFeatures = vi.fn(async () => {
      const answer = answers.shift() ?? []
      if (answer instanceof Error) throw answer
      return answer
    })
    const done = unlockAfterPurchase({
      provider: provider(['pro', 'unmapped']),
      mapping: { pro: 'pro' },
      fetchFeatures,
      onFeatures: (features) => seen.push(features),
      sleep: async (ms) => {
        waits.push(ms)
      },
      ...options,
    })
    return { done, seen, waits, fetchFeatures }
  }

  it('opens the store features at once and stops when the backend agrees', async () => {
    const { done, seen, waits } = run([['beta'], ['beta', 'pro']])
    expect(await done).toEqual({ features: ['beta', 'pro'], confirmed: true })
    expect(seen).toEqual([['pro'], ['beta', 'pro'], ['beta', 'pro']])
    expect(waits).toEqual([1000])
  })

  it('backs off, skips failed asks, and keeps the store features when the asks run out', async () => {
    const { done, seen, waits, fetchFeatures } = run([new Error('offline'), ['beta']], { attempts: 4, delay: 10 })
    expect(await done).toEqual({ features: ['pro'], confirmed: false })
    expect(fetchFeatures).toHaveBeenCalledTimes(4)
    expect(waits).toEqual([10, 20, 40])
    expect(seen).toEqual([['pro'], ['beta', 'pro'], ['pro'], ['pro']])
  })

  it('answers the held features, store ones included, when the backend never agrees', async () => {
    const { done } = run([['beta']], { attempts: 1 })
    expect(await done).toEqual({ features: ['beta', 'pro'], confirmed: false })
  })

  it('waits until the backend holds every store feature, not just one', async () => {
    const seen: string[][] = []
    const answers = [['pro'], ['pro', 'team']]
    const result = await unlockAfterPurchase({
      provider: provider(['pro', 'team']),
      mapping: { pro: 'pro', team: 'team' },
      fetchFeatures: async () => answers.shift()!,
      onFeatures: (features) => seen.push(features),
      sleep: async () => undefined,
    })
    expect(result).toEqual({ features: ['pro', 'team'], confirmed: true })
    expect(seen).toEqual([
      ['pro', 'team'],
      ['pro', 'team'],
      ['pro', 'team'],
    ])
  })

  it('keeps the store features when every ask fails', async () => {
    const { done, waits } = run([new Error('a'), new Error('b')], { attempts: 2, delay: 5 })
    expect(await done).toEqual({ features: ['pro'], confirmed: false })
    expect(waits).toEqual([5])
  })

  it('asks six times, from one second, by default, and really waits', async () => {
    vi.useFakeTimers()
    try {
      const fetchFeatures = vi.fn(async () => [])
      let finished = false
      const done = unlockAfterPurchase({
        provider: provider(['pro']),
        mapping: { pro: 'pro' },
        fetchFeatures,
        onFeatures: () => undefined,
      }).then((result) => {
        finished = true
        return result
      })
      await vi.advanceTimersByTimeAsync(30_999)
      expect(fetchFeatures).toHaveBeenCalledTimes(5)
      expect(finished).toBe(false)
      await vi.advanceTimersByTimeAsync(1)
      expect(fetchFeatures).toHaveBeenCalledTimes(6)
      expect(await done).toEqual({ features: ['pro'], confirmed: false })
    } finally {
      vi.useRealTimers()
    }
  })
})
