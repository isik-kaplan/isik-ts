import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  anyVersion,
  etagOf,
  freshIdempotencyKey,
  idempotencyKey,
  ifMatch,
  isPreconditionFailed,
  isPreconditionRequired,
  readConflict,
  retryAfterOf,
} from '../../src/http'

function withRetryAfter(value?: string) {
  return { headers: new Headers(value === undefined ? {} : { 'Retry-After': value }) }
}

describe('retryAfterOf', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-10-21T12:00:00Z'))
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it.each([
    ['delta-seconds', '120', 120],
    ['zero', '0', 0],
    ['delta-seconds with whitespace around it', ' 30 ', 30],
    ['an IMF-fixdate', 'Wed, 21 Oct 2026 12:01:30 GMT', 90],
    ['an RFC 850 date', 'Wednesday, 21-Oct-26 12:00:10 GMT', 10],
    ['an asctime date', 'Wed Oct 21 12:00:05 2026', 5],
    ['an asctime date with a one-digit day', 'Fri Oct  2 12:00:00 2026', 0],
    ['a date already past', 'Sun, 06 Nov 1994 08:49:37 GMT', 0],
  ])('reads %s', (_, value, seconds) => {
    expect(retryAfterOf(withRetryAfter(value))).toBe(seconds)
  })

  it('rounds a date up to the whole second', () => {
    vi.setSystemTime(new Date('2026-10-21T12:00:00.200Z'))
    expect(retryAfterOf(withRetryAfter('Wed, 21 Oct 2026 12:00:02 GMT'))).toBe(2)
  })

  it('reads a two-digit RFC 850 year more than 50 years ahead as the past century', () => {
    // 2094 would be 68 years ahead, so 94 is 1994 - long past.
    expect(retryAfterOf(withRetryAfter('Sunday, 06-Nov-94 08:49:37 GMT'))).toBe(0)
  })

  it('reads a two-digit RFC 850 year exactly 50 years ahead as this century', () => {
    expect(retryAfterOf(withRetryAfter('Wednesday, 21-Oct-76 12:00:00 GMT'))).toBeGreaterThan(0)
  })

  it('reads a two-digit RFC 850 year within 50 years ahead as this century', () => {
    expect(retryAfterOf(withRetryAfter('Thursday, 21-Oct-27 12:00:00 GMT'))).toBe(365 * 24 * 60 * 60)
  })

  it.each(
    ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'].map((month, index) => [
      month,
      index,
    ])
  )('reads the month %s', (month, index) => {
    const expected = (Date.UTC(2027, index as number, 1) - Date.now()) / 1000
    expect(retryAfterOf(withRetryAfter(`Mon, 01 ${month} 2027 00:00:00 GMT`))).toBe(expected)
  })

  it.each([
    ['no response', undefined],
    ['a null response', null],
    ['no header', withRetryAfter()],
    ['an empty header', withRetryAfter('')],
    ['a negative number', withRetryAfter('-1')],
    ['a fraction', withRetryAfter('1.5')],
    ['words', withRetryAfter('soon')],
    ['a date in another form', withRetryAfter('2026-10-21T12:01:00Z')],
    ['a date in another zone', withRetryAfter('Wed, 21 Oct 2026 12:01:30 CET')],
  ])('answers null for %s', (_, response) => {
    expect(retryAfterOf(response)).toBeNull()
  })
})

describe('etagOf', () => {
  it.each([
    ['a strong tag', '"v1"'],
    ['a weak tag, W/ kept', 'W/"v1"'],
  ])('reads %s verbatim', (_, value) => {
    expect(etagOf({ headers: new Headers({ ETag: value }) })).toBe(value)
  })

  it.each([
    ['no response', undefined],
    ['a null response', null],
    ['no header', { headers: new Headers() }],
  ])('answers null for %s', (_, response) => {
    expect(etagOf(response)).toBeNull()
  })
})

describe('freshIdempotencyKey', () => {
  it('makes a new key each call, a random UUID by default', () => {
    const first = freshIdempotencyKey()['Idempotency-Key']
    expect(first).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    expect(freshIdempotencyKey()['Idempotency-Key']).not.toBe(first)
  })

  it('takes the generator', () => {
    expect(freshIdempotencyKey(() => 'k1')).toEqual({ 'Idempotency-Key': 'k1' })
  })

  it('builds the UUID from getRandomValues where randomUUID is missing, and names the polyfill without either', () => {
    const real = globalThis.crypto
    vi.stubGlobal('crypto', { getRandomValues: (bytes: Uint8Array) => real.getRandomValues(bytes) })
    try {
      expect(freshIdempotencyKey()['Idempotency-Key']).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
      )
      vi.stubGlobal('crypto', undefined)
      expect(() => freshIdempotencyKey()).toThrow(
        /^freshIdempotencyKey: .* pass `generate`, or install a polyfill: expo-crypto/
      )
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('readConflict', () => {
  const header = { headers: new Headers({ ETag: '"h"' }) }

  it("reads isik's 412: the body's current, and its etag ahead of the header", () => {
    expect(readConflict({ current: { id: 1, etag: '"b"' } }, header)).toEqual({
      current: { id: 1, etag: '"b"' },
      etag: '"b"',
    })
  })

  it.each([
    ['current has no etag', { current: { id: 1 } }, { id: 1 }],
    ['its etag is empty', { current: { etag: '' } }, { etag: '' }],
    ['its etag is not a string', { current: { etag: 3 } }, { etag: 3 }],
    ['there is no current', { detail: 'x' }, undefined],
    ['there is no body', undefined, undefined],
    ['the body is null', null, undefined],
  ])('falls back to the header when %s', (_, body, current) => {
    expect(readConflict(body, header)).toEqual({ current, etag: '"h"' })
  })

  it('answers a null etag with neither', () => {
    expect(readConflict({}, undefined)).toEqual({ current: undefined, etag: null })
  })
})

describe('ifMatch', () => {
  it.each(['"v1"', 'W/"v1"', '*'])('sends %s as given', (etag) => {
    expect(ifMatch(etag)).toEqual({ 'If-Match': etag })
  })

  it('refuses an empty tag', () => {
    expect(() => ifMatch('')).toThrow(
      new TypeError('ifMatch: an empty ETag matches nothing - pass the one the server sent, or "*"')
    )
  })
})

describe.each([
  ['isPreconditionFailed', isPreconditionFailed, 412],
  ['isPreconditionRequired', isPreconditionRequired, 428],
])('%s', (_, predicate, status) => {
  it(`is true for a ${status}`, () => {
    expect(predicate({ status })).toBe(true)
  })

  it.each([
    ['another status', { status: 400 }],
    ['no response', undefined],
    ['a null response', null],
  ])('is false for %s', (_, response) => {
    expect(predicate(response)).toBe(false)
  })
})

describe('anyVersion', () => {
  it('is If-Match: *', () => {
    expect(anyVersion()).toEqual({ 'If-Match': '*' })
  })
})

describe('idempotencyKey', () => {
  it('is the Idempotency-Key header for the key', () => {
    expect(idempotencyKey('k-1')).toEqual({ 'Idempotency-Key': 'k-1' })
  })

  it('refuses an empty key', () => {
    expect(() => idempotencyKey('')).toThrow(new TypeError('idempotencyKey: an empty key names no attempt'))
  })
})
