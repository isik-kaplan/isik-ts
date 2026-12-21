# Changelog (`@isikk/core/changelog`)

The app side of isik's changelog. `GET /v0/changelog/` lists the releases newest first, with
Unreleased left out. This module types that and tells whether a newer version than the running one
is out. Pure TypeScript, no React.

```ts
import { CHANGE_KINDS, type Release, newerRelease } from '@isikk/core/changelog'

const releases: Release[] = await api.changelog()
const newer = newerRelease(releases, appVersion) // a Release, or null
if (newer) showLine(`Version ${newer.version} is out`)
```

## Types

- `Release`: `{ version, date, sections }`; `date` is ISO (`2026-12-21`).
- `ReleaseSection`: `{ kind, entries }`; `entries` are the lines of that section.
- `ChangeKind`: `'added' | 'changed' | 'deprecated' | 'removed' | 'fixed' | 'security'`.
- `CHANGE_KINDS`: those kinds in Keep a Changelog's order, e.g. for translation keys or a fixed order.

## Versions

- `compareVersions(a, b)` orders two MAJOR.MINOR.PATCH versions, each part as a number, so 0.10.0
  comes after 0.9.0. It answers a negative number when `a` is older, a positive one when newer, and 0
  when equal, so `releases.sort((x, y) => compareVersions(y.version, x.version))` puts the newest
  first. Anything else (`v1.2.3`, `1.2`, a pre-release suffix, spaces) throws a `RangeError` naming
  it.
- `newerRelease(releases, running)` answers the newest release when it is newer than `running`,
  else null. It finds the newest itself rather than trusting the order, and passes over releases
  without a MAJOR.MINOR.PATCH version. A `running` version that isn't one, such as `''` or a
  development build's, answers null: no line.
