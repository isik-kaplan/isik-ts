# Changelog (`@isikk/core/changelog`)

Release notes for people using the app: `GET /v0/release-notes/`, which a project from the isik
template serves on top of isik's `isik.changelog`, the "a newer version is out" line, and the
`RELEASE_NOTES` files that `isikk-release` sends to the stores. Pure TypeScript, no React.

```ts
import { type ReleaseNotes, newerRelease } from '@isikk/core/changelog'

const releases: ReleaseNotes[] = await api.releaseNotes() // in the request's language
const newer = newerRelease(releases, appVersion) // a ReleaseNotes, or null
if (newer) showLine(`Version ${newer.version} is out`)
```

## Types

- `ReleaseNotes`: `{ version, date, notes }`, as `GET /v0/release-notes/` lists them: newest first,
  Unreleased left out, in the request's language (`?language=` or `Accept-Language`, English as the
  fallback). `date` is ISO (`2026-12-21`), and `notes` are plain-text entries.

## Versions

- `compareVersions(a, b)` orders two MAJOR.MINOR.PATCH versions, each part as a number, so 0.10.0
  comes after 0.9.0. It answers a negative number when `a` is older, a positive one when newer, and 0
  when equal, so `releases.sort((x, y) => compareVersions(y.version, x.version))` puts the newest
  first. Anything else (`v1.2.3`, `1.2`, a pre-release suffix, spaces) throws a `RangeError` naming
  it.
- `newerRelease(releases, running)` answers the newest release when it is newer than `running`,
  else null. It takes anything with a `version`. It finds the newest itself rather than trusting the
  order, and passes over releases without a MAJOR.MINOR.PATCH version. A `running` version that
  isn't one, such as `''` on a development build, answers null, so dev builds never claim an update.

## Release notes files

A `RELEASE_NOTES/<lang>.md` file looks like this:

```md
# Release notes

## [Unreleased]

- Not out yet

## [1.2.0] - 2026-12-21

- Search finds **saved** places; see [the guide][guide].
- Faster start, and a long entry that goes on
  over a line indented by two spaces

## [1.1.0] - 2026-12-01

- ...

[guide]: https://example.com/guide
```

- `notesFor(markdown, version)` answers the entries of `version` as plain text. Links keep their
  words, and code, bold and emphasis lose their marks. A bullet goes on over lines indented by two
  spaces; any other line (link definitions, blank lines) is passed over. It throws when the version
  has no section, or its section has no entries.
- `storeText(notes)` joins notes as a store shows them: `• ` and the entry, one per line.
