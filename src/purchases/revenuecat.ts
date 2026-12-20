import { type Offer, type Outcome, PurchasesNotConfigured, type PurchasesProvider } from './provider'

type Product = { priceString: string; price: number; pricePerMonthString?: string | null }
type Package = { product: Product }
type CustomerInfo = { entitlements: { active: Record<string, unknown> } }

/** The part of react-native-purchases' default export the adapter uses. */
export type RevenueCatSdk = {
  configure(options: { apiKey: string; appUserID: string }): void
  logIn(appUserID: string): Promise<unknown>
  getOfferings(): Promise<{ current: { monthly: Package | null; annual: Package | null } | null }>
  purchasePackage(pack: never): Promise<unknown>
  restorePurchases(): Promise<CustomerInfo>
  getCustomerInfo(): Promise<CustomerInfo>
  showManageSubscriptions(): Promise<void>
}

export type RevenueCatOptions = {
  /** react-native-purchases' default export. Passed in, so this package never imports React Native. */
  sdk: RevenueCatSdk
  /** `Platform.OS`. */
  platform: string
  /** RevenueCat's public SDK keys, one per store. A platform without one sells nothing. */
  keys: { ios?: string; android?: string }
}

/**
 * A `PurchasesProvider` over RevenueCat. The SDK is configured once, for the first account; a later
 * account logs in instead, as RevenueCat asks.
 */
export function revenueCatProvider({ sdk, platform, keys }: RevenueCatOptions): PurchasesProvider {
  const key = platform === 'ios' || platform === 'android' ? keys[platform] : undefined
  let account: string | undefined

  function ready(): RevenueCatSdk {
    if (account === undefined) throw new PurchasesNotConfigured()
    return sdk
  }
  const active = (info: CustomerInfo) => Object.keys(info.entitlements.active)
  function offer(period: Offer['period'], pack: Package): Offer {
    return {
      period,
      price: pack.product.priceString,
      amount: pack.product.price,
      perMonth: period === 'yearly' ? (pack.product.pricePerMonthString ?? null) : null,
      pack,
    }
  }

  return {
    async configure(appUserId) {
      if (!key) return false
      if (account === undefined) sdk.configure({ apiKey: key, appUserID: appUserId })
      else if (account !== appUserId) await sdk.logIn(appUserId)
      account = appUserId
      return true
    },
    async offers() {
      const current = (await ready().getOfferings()).current
      const found: Offer[] = []
      if (current?.monthly) found.push(offer('monthly', current.monthly))
      if (current?.annual) found.push(offer('yearly', current.annual))
      return found
    },
    async buy(chosen): Promise<Outcome> {
      const store = ready()
      try {
        await store.purchasePackage(chosen.pack as never)
        return 'bought'
      } catch (error) {
        return (error as { userCancelled?: unknown } | null)?.userCancelled === true ? 'cancelled' : 'failed'
      }
    },
    async restore() {
      return active(await ready().restorePurchases())
    },
    async manage() {
      await ready().showManageSubscriptions()
    },
    async activeEntitlements() {
      return active(await ready().getCustomerInfo())
    },
  }
}
