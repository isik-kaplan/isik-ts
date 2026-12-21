import { readFile, readdir } from 'fs/promises'
import path from 'path'

import { notesFor, storeText } from '../changelog'
import type { Platform, ReleaseConfig } from './config'

/** One store language's notes for this release. */
export interface StoreNotes {
  /** The store's locale, e.g. `en-US`. */
  locale: string
  /** The file it came from, e.g. `en.md`. */
  file: string
  /** What the store shows: one "• " line per entry. */
  text: string
}

/** The longest text each store takes per language: Play's releaseNotes, TestFlight's What to Test. */
export const NOTES_LIMIT: Record<Platform, number> = { android: 500, ios: 4000 }

/**
 * The release-notes files among a folder's entries: the `.md` files, `en.md` first and the rest
 * sorted, so the order doesn't depend on how the file system lists a folder.
 */
export function notesFiles(names: readonly string[]): string[] {
  const files = names.filter((name) => name.endsWith('.md')).sort()
  return files.includes('en.md') ? ['en.md', ...files.filter((name) => name !== 'en.md')] : files
}

/**
 * The notes for `version` from every `<lang>.md` in the config's notes folder, English first. Fails
 * without `en.md`, without a section for the version in any file, for a language that
 * `notes.locales` doesn't map, and for text longer than the store takes. Null when the config has no
 * `notes`: the release then sends none.
 */
export async function releaseNotes(
  root: string,
  notes: ReleaseConfig['notes'],
  version: string,
  platform: Platform
): Promise<StoreNotes[] | null> {
  if (!notes) return null
  const dir = path.resolve(root, notes.dir)
  const locales = notes.locales ?? { en: 'en-US' }
  const files = notesFiles(await readdir(dir).catch(() => [] as string[]))
  if (files[0] !== 'en.md') throw new Error(`release: ${dir} has no en.md, the English release notes`)
  const found: StoreNotes[] = []
  for (const file of files) {
    const language = file.slice(0, -'.md'.length)
    const locale = Object.prototype.hasOwnProperty.call(locales, language) ? locales[language] : undefined
    if (!locale) throw new Error(`release: notes.locales has no store locale for ${file}: add "${language}"`)
    let text: string
    try {
      text = storeText(notesFor(await readFile(path.join(dir, file), 'utf8'), version))
    } catch (error) {
      throw new Error(`release: ${path.join(dir, file)}: ${(error as Error).message}`)
    }
    const length = [...text].length
    const limit = NOTES_LIMIT[platform]
    if (length > limit) {
      throw new Error(
        `release: the ${version} notes in ${file} are ${length} characters, over the ${limit} the store takes`
      )
    }
    found.push({ locale, file, text })
  }
  return found
}
