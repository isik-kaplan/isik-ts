/** How often a plan bills. */
export type Period = 'monthly' | 'yearly'

/** A plan the store sells now, at its own price in the person's currency. */
export type Offer = {
  period: Period
  /** The price as the store formats it, e.g. "€4.99". */
  price: string
  /** The same price as a number, in the store's currency, e.g. to work out what a yearly plan saves. */
  amount: number
  /** A yearly plan's price per month as the store formats it; null for a monthly plan. */
  perMonth: string | null
  /** The provider's own package: pass the offer back to `buy` unchanged. */
  pack: unknown
}

export type Outcome = 'bought' | 'cancelled' | 'failed'

/**
 * A billing provider. The app sells through one and unlocks on the backend's features, never on what a
 * provider says, so a provider can be swapped without touching what a purchase opens.
 */
export type PurchasesProvider = {
  /**
   * Signs the store in as this account, the backend's user id, so the provider's webhook names the right
   * person. Call it at sign-in and again whenever the signed-in account changes. False when this build
   * has no key for the platform: it sells nothing, and the paywall should say so.
   */
  configure(appUserId: string): Promise<boolean>
  /** The plans on sale, monthly first. Empty when the store offers none. */
  offers(): Promise<Offer[]>
  buy(offer: Offer): Promise<Outcome>
  /** Finds earlier purchases on this store account and answers the entitlements now active. */
  restore(): Promise<string[]>
  /** Opens the store's own subscription page: changing plan, cancelling, fixing payment. */
  manage(): Promise<void>
  /** The provider's entitlements active for the configured account. */
  activeEntitlements(): Promise<string[]>
}

/** Thrown by a provider used before `configure` answered true. */
export class PurchasesNotConfigured extends Error {
  constructor() {
    super('purchases: the provider is not configured: call configure(appUserId) first, and check it answered true')
    this.name = 'PurchasesNotConfigured'
  }
}
