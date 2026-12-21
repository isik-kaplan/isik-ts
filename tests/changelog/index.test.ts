import { fc, test } from '@fast-check/vitest'

import { describe, expect, it } from 'vitest'

import * as changelog from '../../src/changelog'
import { CHANGE_KINDS, type Release, compareVersions, newerRelease } from '../../src/changelog'

const release = (version: string): Release => ({
  version,
  date: '2026-12-21',
  sections: [{ kind: 'added', entries: [version] }],
})

describe('the entry point', () => {
  it('exports the kinds and the version helpers', () => {
    expect(Object.keys(changelog).sort()).toEqual(['CHANGE_KINDS', 'compareVersions', 'newerRelease'])
  })
})

describe('CHANGE_KINDS', () => {
  it("lists Keep a Changelog's kinds in order", () => {
    expect(CHANGE_KINDS).toEqual(['added', 'changed', 'deprecated', 'removed', 'fixed', 'security'])
  })
})

describe('compareVersions', () => {
  it('compares each part as a number, major first', () => {
    expect(compareVersions('0.10.0', '0.9.0')).toBeGreaterThan(0)
    expect(compareVersions('0.9.0', '0.10.0')).toBeLessThan(0)
    expect(compareVersions('1.0.0', '0.99.99')).toBeGreaterThan(0)
    expect(compareVersions('1.2.10', '1.2.9')).toBe(1)
    expect(compareVersions('1.3.0', '1.2.9')).toBe(1)
    expect(compareVersions('2.0.0', '10.0.0')).toBe(-8)
    expect(compareVersions('1.2.3', '1.2.3')).toBe(0)
    expect(compareVersions('01.2.3', '1.2.3')).toBe(0)
  })

  it('refuses anything but MAJOR.MINOR.PATCH, naming the bad one', () => {
    for (const bad of ['', '1.2', '1.2.3.4', 'v1.2.3', '1.2.3-rc.1', ' 1.2.3', '1.2.3 ', 'a.b.c', '1.2.3\n']) {
      expect(() => compareVersions(bad, '1.0.0')).toThrow(
        new RangeError(`changelog: not a MAJOR.MINOR.PATCH version: ${JSON.stringify(bad)}`)
      )
      expect(() => compareVersions('1.0.0', bad)).toThrow(
        new RangeError(`changelog: not a MAJOR.MINOR.PATCH version: ${JSON.stringify(bad)}`)
      )
    }
  })

  const version = fc.tuple(fc.nat(50), fc.nat(50), fc.nat(50))
  test.prop([version, version])('orders like the tuples, and the other way round when swapped', (a, b) => {
    const order = a[0] - b[0] || a[1] - b[1] || a[2] - b[2]
    const result = compareVersions(a.join('.'), b.join('.'))
    expect(Math.sign(result)).toBe(Math.sign(order))
    expect(Math.sign(compareVersions(b.join('.'), a.join('.')))).toBe(-Math.sign(order))
  })
})

describe('newerRelease', () => {
  const releases = [release('0.10.0'), release('0.9.1'), release('0.9.0')]

  it('answers the newest release when it is newer than the running one', () => {
    expect(newerRelease(releases, '0.9.0')).toBe(releases[0])
    expect(newerRelease(releases, '0.9.10')).toBe(releases[0])
  })

  it('answers null when the running version is the newest or newer', () => {
    expect(newerRelease(releases, '0.10.0')).toBeNull()
    expect(newerRelease(releases, '1.0.0')).toBeNull()
    expect(newerRelease([], '1.0.0')).toBeNull()
  })

  it("doesn't trust the order, and passes over releases without a usable version", () => {
    const shuffled = [release('0.9.0'), release('garbage'), release('0.11.0'), release('0.10.0'), release('9')]
    expect(newerRelease(shuffled, '0.9.0')).toBe(shuffled[2])
    expect(newerRelease([release('garbage')], '0.1.0')).toBeNull()
  })

  it('answers null for a running version that is not MAJOR.MINOR.PATCH, such as a development build', () => {
    expect(newerRelease(releases, '')).toBeNull()
    expect(newerRelease(releases, '0.9.0-dev')).toBeNull()
  })
})
