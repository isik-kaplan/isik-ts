/** Keep a Changelog's kinds of change, in the order a release lists them. */
export const CHANGE_KINDS = ['added', 'changed', 'deprecated', 'removed', 'fixed', 'security'] as const

export type ChangeKind = (typeof CHANGE_KINDS)[number]

export type ReleaseSection = { kind: ChangeKind; entries: string[] }

/** One release from isik's `GET /v0/changelog/`, which lists them newest first, Unreleased left out. */
export type Release = { version: string; date: string; sections: ReleaseSection[] }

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
export function newerRelease(releases: readonly Release[], running: string): Release | null {
  if (!parts(running)) return null
  let newest: Release | null = null
  for (const release of releases) {
    if (!parts(release.version)) continue
    if (compareVersions(release.version, newest?.version ?? running) > 0) newest = release
  }
  return newest
}
