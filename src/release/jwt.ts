import { sign } from 'crypto'

/** A response body as JSON: an empty or non-JSON body (a proxy's error page) reads as `{}`. */
export function jsonOf(text: string): Record<string, any> {
  try {
    return JSON.parse(text) as Record<string, any>
  } catch {
    return {}
  }
}

const encode = (value: string | Buffer) => Buffer.from(value).toString('base64url')

/** A signed JWT: ES256 for App Store Connect, RS256 for Google's service accounts. */
export function signJwt(
  alg: 'ES256' | 'RS256',
  header: Record<string, string>,
  payload: Record<string, unknown>,
  privateKey: string
): string {
  const body = `${encode(JSON.stringify({ alg, typ: 'JWT', ...header }))}.${encode(JSON.stringify(payload))}`
  // JOSE's r||s for ES256; an RSA key ignores dsaEncoding.
  const signature = sign('sha256', Buffer.from(body), { key: privateKey, dsaEncoding: 'ieee-p1363' })
  return `${body}.${encode(signature)}`
}
