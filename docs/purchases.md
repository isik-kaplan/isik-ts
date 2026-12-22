# In-app purchases (`@isikk/core/purchases`)

A billing provider behind one interface, RevenueCat first, plus the step that turns a purchase into
the backend's features. The app sells through the provider but gates only on the backend's features:
the provider's webhook grants them there, so a provider can be swapped without changing what a
purchase opens.

```ts
import { revenueCatProvider, unlockAfterPurchase } from '@isikk/core/purchases'

import { Platform } from 'react-native'
import Purchases from 'react-native-purchases'

export const store = revenueCatProvider({
  sdk: Purchases,
  platform: Platform.OS,
  keys: {
    ios: process.env.EXPO_PUBLIC_REVENUECAT_IOS_KEY,
    android: process.env.EXPO_PUBLIC_REVENUECAT_ANDROID_KEY,
  },
})

// At sign-in, and whenever the signed-in account changes:
const selling = await store.configure(String(user.id)) // false: no key in this build; say so

// The paywall:
const offers = await store.offers()
if ((await store.buy(offers[0])) === 'bought') {
  await unlockAfterPurchase({
    provider: store,
    mapping: { pro: 'pro' }, // a copy of the backend's entitlement-to-feature setting
    // isik's features list: objects with name and held
    fetchFeatures: () => api.features().then((list) => list.filter((f) => f.held).map((f) => f.name)),
    onFeatures: setFeatures,
  })
}
```

## The provider

`PurchasesProvider` is what a paywall uses. Any provider fits it:

- `configure(appUserId)` signs the store in as the backend's user id, so the provider's webhook
  names the right person. Call it at sign-in and again when the account changes. It answers false
  when this build has no key for the platform: the build sells nothing, and the paywall should say
  so. Every other call throws `PurchasesNotConfigured` until `configure` has answered true.
- `offers()`: the plans on sale, monthly first, each an `Offer`:
  - `period`: `'monthly'` or `'yearly'`;
  - `price`: the store's formatted price;
  - `amount`: the same price as a number, in the store's currency;
  - `perMonth`: a yearly plan's formatted monthly price, or null;
  - `pack`: the provider's own package; hand the offer back to `buy` as it is.
- `buy(offer)` answers `'bought'`, `'cancelled'` (the person backed out) or `'failed'`.
- `restore()` finds earlier purchases on this store account and answers the entitlements now
  active.
- `manage()` opens the store's own subscription page: changing plan, cancelling, fixing payment.
- `activeEntitlements()`: the provider's entitlements active for the configured account.

## RevenueCat

`revenueCatProvider({ sdk, platform, keys })` adapts `react-native-purchases`. Pass its default
export as `sdk`; this package never imports it or React Native, so the app pins its own version
(checked against 11.1 and 12). `keys` holds RevenueCat's public SDK keys per store (`ios`,
`android`). A platform without a key, `web` included, answers false from `configure`.

Until Expo SDK 58, pin 11.x. The iOS dependency of 12.x, PurchasesHybridCommon 21, isn't on
CocoaPods trunk and needs React Native 0.88 or later, so `pod install` fails on Expo 57.

The SDK is configured once, for the first account. A later account logs in (`Purchases.logIn`)
instead, as RevenueCat asks; configuring the same account again does nothing.

## Unlocking after a purchase

`featuresFor(entitlements, mapping)` maps entitlements to features by the backend's setting, the
same shape (`{"pro": "pro"}`, entitlement to feature). Unnamed entitlements grant nothing, and each
feature comes once.

With isik (0.75.0 and later) the setting is `ISIK['DJANGO']['BILLING']['ENTITLEMENTS']`. isik never
sends it to clients, so the app keeps its own copy, set by hand to match. Several entitlements may
name one feature. The held features come from isik's features list: the `name` of each entry whose
`held` is true. `/me` carries none.

`unlockAfterPurchase(options)` runs after `buy` answers `'bought'` or `restore` finds something. The
webhook reaches the backend a little after the store answers, so it:

1. Maps the store's active entitlements to features and calls `onFeatures` with them, so the app
   opens them at once.
2. Asks `fetchFeatures()` again and again until the backend holds every one of them. Between asks it
   waits `delay` ms, doubling each time (by default 6 asks from 1000 ms, about 31 s in all). A failed
   ask counts as "not yet". After each answer it calls `onFeatures` with the backend's features plus
   the store's.
3. Answers `{ features, confirmed }`. `confirmed` is false when the asks ran out first; `features` is
   still what to treat as held now.

The backend stays the authority. Keep the store's features only for this session: the next launch
reads the backend's features alone, and if the webhook never arrived, they aren't there.

A plan's values (a storage quota, days of history) are feature effects (isik 0.77.0 and later), and
only the backend knows them: the template serves the signed-in person's at
`GET /v0/users/me/feature-effects/`, as `{"effects": {key: {label, fields, values}}}`. Fetch them
again once `unlockAfterPurchase` answers `confirmed: true`. Before that, the backend still has the
old plan, and so do its values. Type them with the app's generated API client; this package has no
types for them, since each app's effects are its own.

Options: `provider`, `mapping`, `fetchFeatures`, `onFeatures`, and optionally `attempts`, `delay`
and `sleep` (for tests).
