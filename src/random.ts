// Random ids without assuming Web Crypto's whole surface. `randomUUID` exists only in a secure context,
// so a dev stack on plain http has none, and bare Hermes - React Native - has no `crypto` at all.

/** Whether this runtime has `crypto.getRandomValues`, which every generator here needs at the least. */
export function hasRandomValues(): boolean {
  return typeof (globalThis.crypto as Partial<Crypto> | undefined)?.getRandomValues === 'function'
}

/** Why there is no random id: what to install, or pass, instead. */
export function noRandomValues(who: string, option: string): TypeError {
  return new TypeError(
    `${who}: this runtime has neither crypto.randomUUID nor crypto.getRandomValues - pass \`${option}\`, or ` +
      'install a polyfill: expo-crypto, or react-native-get-random-values, in React Native'
  )
}

/**
 * A v4 UUID: `crypto.randomUUID()` where there is one, else 16 bytes of `crypto.getRandomValues()` with
 * the version and variant bits set. `who` and `option` name the caller in the error when there is
 * neither.
 */
export function randomUUID(who: string, option: string): string {
  const crypto = globalThis.crypto as Partial<Crypto> | undefined
  if (typeof crypto?.randomUUID === 'function') return crypto.randomUUID()
  if (typeof crypto?.getRandomValues !== 'function') throw noRandomValues(who, option)
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-')
}
