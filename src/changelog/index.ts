/**
 * One release from `GET /v0/release-notes/` (the isik template's backend), newest first, Unreleased
 * left out, in the request's language.
 */
export type ReleaseNotes = { version: string; date: string; notes: string[] }

const VERSION = /^(\d+)\.(\d+)\.(\d+)$/

function parts(version: string): [number, number, number] | null {
  const match = VERSION.exec(version)
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null
}

/**
 * Orders two MAJOR.MINOR.PATCH versions, each part as a number (0.10.0 comes after 0.9.0): negative
 * when `a` is older, positive when newer, 0 when equal. Throws a RangeError for anything else.
 */
export function compareVersions(a: string, b: string): number {
  const left = parts(a)
  const right = parts(b)
  if (!left || !right) {
    throw new RangeError(`changelog: not a MAJOR.MINOR.PATCH version: ${JSON.stringify(left ? b : a)}`)
  }
  return left[0] - right[0] || left[1] - right[1] || left[2] - right[2]
}

/**
 * The newest release, when it is newer than the `running` version: for an app's "a newer version is
 * out" line. Null when nothing is newer, and when `running` isn't a MAJOR.MINOR.PATCH version (a
 * development build). Releases with any other version are passed over.
 */
export function newerRelease<T extends { version: string }>(releases: readonly T[], running: string): T | null {
  if (!parts(running)) return null
  let newest: T | null = null
  for (const release of releases) {
    if (!parts(release.version)) continue
    if (compareVersions(release.version, newest?.version ?? running) > 0) newest = release
  }
  return newest
}

const HEADING = /^##\s+\[([^\]]+)\]/
const SECTION_END = /^#{1,2}\s/

/** Markdown's inline marks off: links keep their words; code, bold and emphasis lose their marks. */
function plain(text: string): string {
  return text
    .split(/(`[^`]*`)/)
    .map((part, index) =>
      index % 2 === 1
        ? part.slice(1, -1)
        : part
            .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
            .replace(/\[([^\]]*)\]\[[^\]]*\]/g, '$1')
            .replace(/\[([^\]]*)\]/g, '$1')
            .replace(/(\*\*|__)(?=\S)(.+?)(?<=\S)\1/g, '$2')
            .replace(/(^|[^\w*])\*(?=\S)(.+?)(?<=\S)\*(?![\w*])/g, '$1$2')
            .replace(/(^|[^\w_])_(?=\S)(.+?)(?<=\S)_(?![\w_])/g, '$1$2')
    )
    .join('')
}

/**
 * The entries of `version` in a RELEASE_NOTES.md, as plain text. The file keeps "## [Unreleased]" first,
 * then "## [X.Y.Z] - YYYY-MM-DD" newest first, each with "- " bullets; a bullet goes on over lines
 * indented by two spaces. Throws when the version has no section, or its section no entries.
 */
export function notesFor(markdown: string, version: string): string[] {
  const lines = markdown.split(/\r?\n/)
  const start = lines.findIndex((line) => HEADING.exec(line)?.[1] === version)
  if (start === -1) throw new Error(`changelog: no section for ${version}`)
  const entries: string[] = []
  for (const line of lines.slice(start + 1)) {
    if (SECTION_END.test(line)) break
    if (line.startsWith('- ')) entries.push(line.slice(2))
    else if (line.startsWith('  ') && entries.length > 0) entries.push(`${entries.pop()!} ${line.trim()}`)
  }
  const notes = entries.map((entry) => plain(entry).trim()).filter((entry) => entry !== '')
  if (notes.length === 0) throw new Error(`changelog: the ${version} section has no entries`)
  return notes
}

/** Notes as a store shows them: one "• " line each. */
export function storeText(notes: readonly string[]): string {
  return notes.map((note) => `• ${note}`).join('\n')
}
