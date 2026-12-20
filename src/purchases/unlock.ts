import type { PurchasesProvider } from './provider'

/**
 * The features these entitlements grant, by the backend's own mapping setting, entitlement to feature
 * (e.g. `{"pro": "pro"}`). Entitlements the mapping doesn't name grant nothing. Each feature once.
 */
export function featuresFor(entitlements: readonly string[], mapping: Readonly<Record<string, string>>): string[] {
  const features: string[] = []
  for (const entitlement of entitlements) {
    const feature = Object.prototype.hasOwnProperty.call(mapping, entitlement) ? mapping[entitlement] : undefined
    if (feature !== undefined && !features.includes(feature)) features.push(feature)
  }
  return features
}

export type UnlockOptions = {
  provider: PurchasesProvider
  /** The backend's entitlement-to-feature setting. */
  mapping: Readonly<Record<string, string>>
  /** The backend's features for the signed-in person. A failure counts as "not yet". */
  fetchFeatures: () => Promise<string[]>
  /** Called first with the store's features, so the app opens them at once, then with each answer. */
  onFeatures: (features: string[]) => void
  /** How many times to ask the backend; 6 by default. */
  attempts?: number
  /** The first wait between asks, doubled after each; 1000 ms by default, so 31 s in all with 6 asks. */
  delay?: number
  sleep?: (ms: number) => Promise<void>
}

export type Unlock = {
  /** What the app should treat as held now: the backend's last answer plus the store's features. */
  features: string[]
  /** Whether the backend came to hold every feature the store granted. */
  confirmed: boolean
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/**
 * After `buy` answered 'bought', or `restore` found something: open what the store granted at once, then
 * ask the backend until it agrees (the provider's webhook reaches it a little later) or the asks run out.
 * The backend stays the authority: the next launch reads only its features.
 */
export async function unlockAfterPurchase({
  provider,
  mapping,
  fetchFeatures,
  onFeatures,
  attempts = 6,
  delay = 1000,
  sleep = wait,
}: UnlockOptions): Promise<Unlock> {
  const granted = featuresFor(await provider.activeEntitlements(), mapping)
  let held = granted
  onFeatures(held)
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (attempt > 0) await sleep(delay * 2 ** (attempt - 1))
    const server = await fetchFeatures().catch(() => undefined)
    if (server === undefined) continue
    held = [...server, ...granted.filter((feature) => !server.includes(feature))]
    onFeatures(held)
    if (granted.every((feature) => server.includes(feature))) return { features: server, confirmed: true }
  }
  return { features: held, confirmed: false }
}
