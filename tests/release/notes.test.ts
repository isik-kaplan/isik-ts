import path from 'path'
import { describe, expect, it } from 'vitest'

import { NOTES_LIMIT, notesFiles, releaseNotes } from '../../src/release/notes'
import { folder } from './support'

const section = (version: string, ...entries: string[]) =>
  `## [Unreleased]\n\n## [${version}] - 2026-12-21\n\n${entries.map((entry) => `- ${entry}`).join('\n')}\n`

describe('notesFiles', () => {
  it('keeps the .md files, en.md first and the rest sorted, whatever order the folder lists them in', () => {
    expect(notesFiles(['fr.md', 'README.txt', 'de.md', 'en.md', 'ar.md'])).toEqual(['en.md', 'ar.md', 'de.md', 'fr.md'])
    expect(notesFiles(['fr.md', 'de.md'])).toEqual(['de.md', 'fr.md'])
    expect(notesFiles(['notes.txt'])).toEqual([])
  })
})

describe('releaseNotes', () => {
  it('reads every language in the folder, English first, mapped to store locales', async () => {
    const root = folder({
      'backend/RELEASE_NOTES/en.md': section('1.2.0', 'New **search**', 'Fixes'),
      'backend/RELEASE_NOTES/de.md': section('1.2.0', 'Neue Suche'),
      'backend/RELEASE_NOTES/ar.md': section('1.2.0', 'بحث'),
      'backend/RELEASE_NOTES/README.txt': 'not notes',
    })
    const notes = { dir: 'backend/RELEASE_NOTES', locales: { en: 'en-US', de: 'de-DE', ar: 'ar-SA' } }
    expect(await releaseNotes(root, notes, '1.2.0', 'android')).toEqual([
      { locale: 'en-US', file: 'en.md', text: '• New search\n• Fixes' },
      { locale: 'ar-SA', file: 'ar.md', text: '• بحث' },
      { locale: 'de-DE', file: 'de.md', text: '• Neue Suche' },
    ])
  })

  it('maps English to en-US by default, and answers null without notes in the config', async () => {
    const root = folder({ 'notes/en.md': section('1.0.0', 'First') })
    expect(await releaseNotes(root, { dir: 'notes' }, '1.0.0', 'ios')).toEqual([
      { locale: 'en-US', file: 'en.md', text: '• First' },
    ])
    expect(await releaseNotes(root, undefined, '1.0.0', 'ios')).toBeNull()
  })

  it('fails without the folder or en.md, or for a language without a store locale', async () => {
    const root = folder({ 'a/de.md': section('1.0.0', 'Eins'), 'b/en.md': section('1.0.0', 'One') })
    for (const dir of ['missing', 'a']) {
      await expect(releaseNotes(root, { dir }, '1.0.0', 'ios')).rejects.toThrow(
        new Error(`release: ${path.join(root, dir)} has no en.md, the English release notes`)
      )
    }
    const both = folder({ 'n/en.md': section('1.0.0', 'One'), 'n/de.md': section('1.0.0', 'Eins') })
    await expect(releaseNotes(both, { dir: 'n' }, '1.0.0', 'ios')).rejects.toThrow(
      new Error('release: notes.locales has no store locale for de.md: add "de"')
    )
    await expect(releaseNotes(both, { dir: 'n', locales: { de: 'de-DE' } }, '1.0.0', 'ios')).rejects.toThrow(
      'no store locale for en.md: add "en"'
    )
    await expect(
      releaseNotes(both, { dir: 'n', locales: { en: 'en-US', de: '', toString: 'x' } }, '1.0.0', 'ios')
    ).rejects.toThrow('no store locale for de.md')
    const proto = folder({ 'n/en.md': section('1.0.0', 'One'), 'n/constructor.md': section('1.0.0', 'x') })
    await expect(releaseNotes(proto, { dir: 'n' }, '1.0.0', 'ios')).rejects.toThrow(
      'no store locale for constructor.md'
    )
  })

  it('names the file whose notes for the version are missing or empty', async () => {
    const root = folder({ 'n/en.md': section('1.0.0', 'One'), 'n/de.md': section('0.9.0', 'Alt') })
    await expect(
      releaseNotes(root, { dir: 'n', locales: { en: 'en-US', de: 'de-DE' } }, '1.0.0', 'ios')
    ).rejects.toThrow(new Error(`release: ${path.join(root, 'n/de.md')}: changelog: no section for 1.0.0`))
    await expect(releaseNotes(root, { dir: 'n' }, '2.0.0', 'ios')).rejects.toThrow(
      `${path.join(root, 'n/en.md')}: changelog: no section for 2.0.0`
    )
  })

  it('refuses notes longer than the store takes, counting characters, not bytes', async () => {
    expect(NOTES_LIMIT).toEqual({ android: 500, ios: 4000 })
    const fits = 'é'.repeat(498)
    const root = folder({ 'n/en.md': section('1.0.0', fits), 'm/en.md': section('1.0.0', `${fits}x`) })
    expect((await releaseNotes(root, { dir: 'n' }, '1.0.0', 'android'))![0]!.text).toHaveLength(500)
    await expect(releaseNotes(root, { dir: 'm' }, '1.0.0', 'android')).rejects.toThrow(
      new Error('release: the 1.0.0 notes in en.md are 501 characters, over the 500 the store takes')
    )
    expect(await releaseNotes(root, { dir: 'm' }, '1.0.0', 'ios')).toHaveLength(1)
    const long = folder({ 'n/en.md': section('1.0.0', 'x'.repeat(3999)) })
    await expect(releaseNotes(long, { dir: 'n' }, '1.0.0', 'ios')).rejects.toThrow('4001 characters, over the 4000')
  })
})
