import { fc, test } from '@fast-check/vitest'

import { describe, expect, it } from 'vitest'

import * as changelog from '../../src/changelog'
import { type ReleaseNotes, compareVersions, newerRelease, notesFor, storeText } from '../../src/changelog'

const release = (version: string): ReleaseNotes => ({ version, date: '2026-12-21', notes: [version] })

describe('the entry point', () => {
  it('exports the version and release-notes helpers', () => {
    expect(Object.keys(changelog).sort()).toEqual(['compareVersions', 'newerRelease', 'notesFor', 'storeText'])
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
      const error = new RangeError(`changelog: not a MAJOR.MINOR.PATCH version: ${JSON.stringify(bad)}`)
      expect(() => compareVersions(bad, '1.0.0')).toThrow(error)
      expect(() => compareVersions('1.0.0', bad)).toThrow(error)
    }
  })

  const version = fc.tuple(fc.nat(50), fc.nat(50), fc.nat(50))
  test.prop([version, version])('orders like the tuples, and the other way round when swapped', (a, b) => {
    const order = a[0] - b[0] || a[1] - b[1] || a[2] - b[2]
    expect(Math.sign(compareVersions(a.join('.'), b.join('.')))).toBe(Math.sign(order))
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

  it("doesn't trust the order, passes over releases without a usable version, and takes any shape", () => {
    const shuffled = [{ version: '0.9.0' }, { version: 'garbage' }, { version: '0.11.0', x: 1 }, { version: '9' }]
    expect(newerRelease(shuffled, '0.9.0')).toBe(shuffled[2])
    expect(newerRelease([release('garbage')], '0.1.0')).toBeNull()
  })

  it('answers null for a running version that is not MAJOR.MINOR.PATCH, such as a development build', () => {
    expect(newerRelease(releases, '')).toBeNull()
    expect(newerRelease(releases, '0.9.0-dev')).toBeNull()
  })
})

const NOTES = `# Release notes

## [Unreleased]

- Not yet

## [1.2.0] - 2026-12-21

- Search finds **saved** places, see [the guide](https://x.example/guide).
- Faster _start_, and a fix for \`snake_case\` names in my_file_name
  and a second line of the same entry
  * kept as text
- A [reference link][ref] and a [shortcut] and ![an image](i.png)

[ref]: https://x.example
[shortcut]: https://y.example

## [1.1.0] - 2026-12-01

- Older
### Not a bullet
- Still 1.1.0
# The end
- Not in any section

## [1.0.0] - 2026-11-01

-
- \`\`

## [0.9.0] - 2026-10-01
`

describe('notesFor', () => {
  it("answers the version's entries as plain text, joining continuation lines", () => {
    expect(notesFor(NOTES, '1.2.0')).toEqual([
      'Search finds saved places, see the guide.',
      'Faster start, and a fix for snake_case names in my_file_name and a second line of the same entry * kept as text',
      'A reference link and a shortcut and an image',
    ])
    expect(notesFor(NOTES, '1.1.0')).toEqual(['Older', 'Still 1.1.0'])
    expect(notesFor(NOTES, 'Unreleased')).toEqual(['Not yet'])
    expect(notesFor(NOTES.replace(/\n/g, '\r\n'), '1.1.0')).toEqual(['Older', 'Still 1.1.0'])
    expect(notesFor('##  [1.0.0]  -  2026-12-21\n- Spaced', '1.0.0')).toEqual(['Spaced'])
    expect(() => notesFor('Not ## [1.0.0] a heading\n- No', '1.0.0')).toThrow('no section for 1.0.0')
  })

  it('strips each kind of mark, and leaves lone marks alone', () => {
    const one = (entry: string) => notesFor(`## [1.0.0]\n- ${entry}\n`, '1.0.0')[0]
    expect(one('**bold** and __bold__ and *em* and _em_')).toBe('bold and bold and em and em')
    expect(one('`**code**` keeps *its* inside')).toBe('**code** keeps its inside')
    expect(one('2 * 3 * 4 and a_b_c and * x * and _ y _')).toBe('2 * 3 * 4 and a_b_c and * x * and _ y _')
    expect(one('x*y*z and **a** b')).toBe('x*y*z and a b')
    expect(one('(*em*) [*em*](u)')).toBe('(em) em')
    expect(one('a ` lone tick')).toBe('a ` lone tick')
    expect(one('  padded  ')).toBe('padded')
    expect(one('*em* first')).toBe('em first')
    expect(one('_em_ first')).toBe('em first')
  })

  it('throws for a version without a section, or a section without entries', () => {
    expect(() => notesFor(NOTES, '2.0.0')).toThrow(new Error('changelog: no section for 2.0.0'))
    expect(() => notesFor(NOTES, '1.2')).toThrow('no section for 1.2')
    expect(() => notesFor(NOTES, '1.0.0')).toThrow(new Error('changelog: the 1.0.0 section has no entries'))
    expect(() => notesFor(NOTES, '0.9.0')).toThrow('the 0.9.0 section has no entries')
    expect(() => notesFor('  continued\n## [1.0.0]\n  continued', '1.0.0')).toThrow('has no entries')
  })
})

describe('storeText', () => {
  it('puts each note on a bulleted line', () => {
    expect(storeText(['One', 'Two'])).toBe('• One\n• Two')
    expect(storeText([])).toBe('')
  })
})
