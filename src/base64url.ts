// base64url, as WebAuthn and Web Push send binary in JSON. Internal: each entry that needs it bundles it.

// Browsers decode unpadded base64 (the forgiving-base64 algorithm), so the padding base64url drops is
// not put back.
export function fromBase64URL(value: string): ArrayBuffer {
  const binary = atob(value.replace(/-/g, '+').replace(/_/g, '/'))
  return Uint8Array.from(binary, (character) => character.charCodeAt(0)).buffer
}

export function toBase64URL(value: ArrayBuffer): string {
  let binary = ''
  for (const byte of new Uint8Array(value)) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '')
}
