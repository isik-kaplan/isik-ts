# Mobile releases (`isikk-release`, `@isikk/core/release`)

`isikk-release` builds an Expo app's iOS or Android release on your own machine, without a build
service, and takes it to TestFlight or a Play track. A generated project wraps it as
`<slug> publish ios|android`. The same steps are exported from `@isikk/core/release` for a project that
wants to call them itself. It runs on Node only and has no dependencies.

```sh
isikk-release ios --dry-run          # check everything and print the plan
isikk-release ios --until build      # a signed, checked .ipa; nothing leaves the machine
isikk-release ios                    # through to the TestFlight group
isikk-release android --credentials env
```

## Options

| Option                        | Meaning                                                                                                                                                |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `--config <file>`             | `release.config.json`, by default in the working folder                                                                                                |
| `--credentials keychain\|env` | where the secrets come from; the Keychain on a Mac, the environment elsewhere                                                                          |
| `--until build\|upload\|done` | `build` stops at a checked artifact. `upload` stops once iOS has uploaded; Android releases in one step. `done` is the default                         |
| `--dry-run`                   | checks the config, the app config, Node, the env, the tools and that every credential exists, then prints the plan. It builds nothing and calls no API |

## `release.config.json`

It sits at the root that gets copied for the build: the npm workspace root that holds the
`package-lock.json`. It holds no secrets.

```json
{
  "app": "apps/mobile",
  "ios": {
    "teamId": "ABCDE12345",
    "scheme": "Dendera",
    "profileName": "Dendera App Store",
    "appStoreId": "6700000000",
    "testflightGroup": "Internal"
  },
  "android": {
    "track": "internal",
    "releaseStatus": "completed",
    "permissions": ["android.permission.INTERNET", "android.permission.POST_NOTIFICATIONS"]
  },
  "notes": { "dir": "../../dendera/RELEASE_NOTES", "locales": { "en": "en-US", "de": "de-DE" } },
  "env": ["EXPO_PUBLIC_API_ORIGIN", "EXPO_PUBLIC_AUTH_ORIGIN"],
  "credentials": { "service": "dendera-release" }
}
```

- The bundle id, package, version and build number come from the app config (`expo config`), so it
  stays the only source of them. iOS needs `ios.buildNumber` and Android `android.versionCode`, set by
  hand. A release refuses a number the store already has, and checks that before the long build.
- iOS also needs `ios.infoPlist.ITSAppUsesNonExemptEncryption` declared. App Store Connect asks about
  it on every build, and it's a legal answer the tool won't guess.
- `android.permissions` lists every permission the bundle may ask for. Libraries add permissions
  (CAMERA, RECORD_AUDIO, SYSTEM_ALERT_WINDOW and others), and any permission not listed fails the
  release, so each one is a deliberate choice: strip it with `blockedPermissions` in the app config, or
  list it.
- `releaseStatus` defaults to `completed`. Use `draft` until Play has published the app once.
- `env` names the build-time values the app needs. A release won't start without them.
- `notes` sends release notes to the stores; without it, a release sends none. See below.

## Release notes

`notes.dir` (relative to the config) is a folder of `<lang>.md` files, one per language, and `en.md`
is required. Each file keeps the format of
[`notesFor`](changelog.md#release-notes-files): `## [Unreleased]` first, then
`## [X.Y.Z] - YYYY-MM-DD` newest first, with `- ` bullets. `notes.locales` maps each file's language
to the store's locale, and defaults to `{ "en": "en-US" }`.

For the app config's version, a release reads the section of every file, as plain text with one
`• ` line per entry. Before building, it fails when:

- the folder has no `en.md`;
- any file has no entries for the version (a translation that has fallen behind included: remove
  the file or add the section);
- `notes.locales` has no store locale for a file's language;
- a language's text is longer than the store takes: 500 characters on Play, 4000 for TestFlight.

The dry run makes the same checks before it reads any credential, so a project without secrets (CI,
say) can check its notes, and it names the locales in its plan.

- Android sends the notes as the track release's `releaseNotes`, one per locale.
- iOS sets the build's TestFlight What to Test (`betaBuildLocalizations`) per locale once the build
  is processed, before adding it to the group. With `--until upload`, the build isn't processed yet,
  so no notes are set.

## Credentials

The secrets never touch the repo. Each one is a named item: a Keychain item with the service
`<service>.<item>`, or an environment variable `<SERVICE>_<ITEM>`, as in `DENDERA_RELEASE_ASC_API_KEY`.

| Item                      | What                                                                          |
| ------------------------- | ----------------------------------------------------------------------------- |
| `asc-api-key`             | the App Store Connect team key, as JSON: `{ issuer_id, key_id, private_key }` |
| `ios-dist-key`            | the Apple Distribution certificate's private key, as PEM                      |
| `ios-dist-cert`           | the Apple Distribution certificate, as PEM                                    |
| `play-service-account`    | the Play publisher service account's JSON key                                 |
| `android-upload-keystore` | the upload keystore (PKCS#12), base64                                         |
| `android-upload-password` | its password (the key's too)                                                  |
| `android-upload-alias`    | the key's alias                                                               |

The provisioning profile is downloaded by name from App Store Connect on every run, so it isn't stored.
The distribution key and certificate are kept as separate PEM items because macOS `security` can't
read an OpenSSL 3 AES PKCS#12.

## What a release does

Both platforms start the same way:

- They refuse a Node whose major version differs from the project's `.nvmrc` or `.node-version`.
- They copy the files git knows into a temporary folder, so the developer's own `ios/`, `android/` and
  `node_modules` are never touched.
- They run `npm ci`, then `npm run build:packages` when the project has that script, then
  `expo prebuild --clean`.
- They run every command without `NODE_ENV` (with `NODE_ENV=production`, `npm ci` skips the dev
  dependencies prebuild needs) and without any of the release's secrets.

iOS:

1. Switch the app target to manual signing with the profile.
2. Set up a keychain of its own holding the distribution key and certificate and Xcode's WWDR
   intermediates (the Mac's own copy may be the expired one), put it first in the search list, and
   copy the profile where Xcode looks. Cleanup undoes all of it, on success, failure or Ctrl-C.
3. Archive and export for App Store Connect.
4. Check that the app is signed by Apple Distribution for the team, that `aps-environment` is
   `production`, and that the Info.plist version and build match the app config.
5. Upload with `altool`, writing the API key to a 0600 folder for that command only.
6. Wait for processing, set What to Test from the release notes, then add the build to the
   TestFlight group. An internal group that sees every
   build needs nothing.

Android:

1. `gradlew bundleRelease` signed with the upload key. The keystore goes to a 0600 file, and its
   password reaches Gradle through the environment, never the command line.
2. Check that the bundle is signed by the upload key's certificate, and check its permissions.
3. In one Play edit, upload the bundle, release it on the track with its release notes, and commit. If any step fails, the
   edit is deleted.

What a release keeps is the `.ipa` or `.aab`, in the temporary folder whose path it prints. One-time
setup (the distribution certificate, the App ID, the profile, the upload keystore, the store records)
isn't part of it.
