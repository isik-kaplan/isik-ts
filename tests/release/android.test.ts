// @vitest-environment node
import { generateKeyPairSync } from 'crypto'
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'fs'
import path from 'path'
import { describe, expect, it } from 'vitest'

import {
  checkPermissions,
  fingerprint,
  permissionsIn,
  releaseAndroid,
  releasePermissions,
} from '../../src/release/android'
import type { LoadedConfig } from '../../src/release/config'
import { PLAY } from '../../src/release/play'
import { fake, folder } from './support'

const MANIFEST = `<manifest xmlns:android="http://schemas.android.com/apk/res/android">
  <uses-permission android:name="android.permission.INTERNET" />
  <uses-permission-sdk-23 android:maxSdkVersion="28" android:name="android.permission.CAMERA"/>
  <uses-permission
      android:name="android.permission.VIBRATE" />
  <uses-permissionX android:name="not.a.permission" />
  <permission android:name="app.x.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION" />
</manifest>`

describe('permissions', () => {
  it('reads every uses-permission of a manifest', () => {
    expect(permissionsIn(MANIFEST)).toEqual([
      'android.permission.INTERNET',
      'android.permission.CAMERA',
      'android.permission.VIBRATE',
    ])
  })

  it('names, sorted and once each, the permissions not allowed', () => {
    checkPermissions(['A', 'B', 'A'], ['A', 'B'])
    checkPermissions([], [])
    expect(() => checkPermissions(['Z', 'A', 'Z', 'OK'], ['OK'])).toThrow(
      new Error(
        'release: the bundle asks for A, Z, which android.permissions does not allow - strip them in the app config ' +
          '(blockedPermissions), or allow them'
      )
    )
  })

  it("reads the release build's merged manifests only", async () => {
    const android = folder({
      'app/build/intermediates/merged_manifests/release/AndroidManifest.xml': MANIFEST,
      'app/build/intermediates/merged_manifest/release/processReleaseMainManifest/AndroidManifest.xml':
        '<uses-permission android:name="EXTRA" />',
      'app/build/intermediates/merged_manifests/debug/AndroidManifest.xml': '<uses-permission android:name="DEBUG" />',
      'app/build/intermediates/packaged_manifests/release/AndroidManifest.xml': '<uses-permission android:name="P" />',
      'app/build/intermediates/merged_manifests/release/output-metadata.json': '<uses-permission android:name="J" />',
      'app/build/intermediates/merged_manifestsX/release/AndroidManifest.xml': '<uses-permission android:name="X" />',
      'app/build/intermediates/unmerged_manifests/Release/AndroidManifest.xml': '<uses-permission android:name="U" />',
    })
    expect((await releasePermissions(android)).sort()).toEqual([
      'EXTRA',
      'android.permission.CAMERA',
      'android.permission.INTERNET',
      'android.permission.VIBRATE',
    ])
  })

  it('fails without a merged release manifest', async () => {
    const android = folder({ 'app/build/intermediates/merged_manifests/debug/AndroidManifest.xml': '' })
    await expect(releasePermissions(android)).rejects.toThrow(
      new Error(`release: no merged release manifest under ${path.join(android, 'app/build/intermediates')}`)
    )
  })
})

describe('fingerprint', () => {
  it("reads keytool's first SHA256 fingerprint", () => {
    expect(fingerprint('SHA1: 00:11\n\t SHA256: AB:CD:01\nSHA256: FF:FF\n')).toBe('AB:CD:01')
    expect(() => fingerprint(' nothing \n')).toThrow(
      new Error('release: keytool printed no SHA256 fingerprint:\nnothing')
    )
    expect(() => fingerprint('SHA256: zz')).toThrow('no SHA256 fingerprint')
  })
})

const ACCOUNT = {
  client_email: 'svc@x',
  private_key: generateKeyPairSync('rsa', { modulusLength: 2048 })
    .privateKey.export({ type: 'pkcs8', format: 'pem' })
    .toString(),
}

function harness({ existing = [] as number[], signer = 'AA:BB', uploaded = 7 } = {}) {
  const root = folder({ 'package.json': JSON.stringify({}), 'apps/mobile/app.json': '{}' })
  const loaded: LoadedConfig = {
    root,
    config: {
      app: 'apps/mobile',
      android: { track: 'internal', permissions: ['android.permission.INTERNET'] },
      env: ['EXPO_PUBLIC_API'],
      credentials: { service: 'acme-release' },
    },
  }
  const secrets: Record<string, string> = {
    'android-upload-keystore': Buffer.from('keystore-bytes').toString('base64'),
    'android-upload-password': 'pw',
    'android-upload-alias': 'upload',
    'play-service-account': JSON.stringify(ACCOUNT),
  }
  const read: string[] = []
  const credentials = async (item: string) => {
    read.push(item)
    return secrets[item]
  }
  const h = fake({
    env: { EXPO_PUBLIC_API: 'https://api', NODE_ENV: 'production', ACME_RELEASE_X: 's' },
    platform: 'linux',
  })
  const seen: Record<string, unknown> = {}
  h.on('git ls-files', () => ({ stdout: 'package.json\0apps/mobile/app.json\0' }))
  h.on('npx expo config', () => ({
    stdout: JSON.stringify({ version: '1.0.0', android: { package: 'app.x', versionCode: 7 } }),
  }))
  h.on('./gradlew bundleRelease', ({ options, args }) => {
    const store = args[1].split('=')[1]
    seen.store = readFileSync(store, 'utf8')
    seen.storeMode = statSync(store).mode & 0o777
    const app = path.join(options.cwd!, 'app/build')
    mkdirSync(path.join(app, 'outputs/bundle/release'), { recursive: true })
    writeFileSync(path.join(app, 'outputs/bundle/release/app-release.aab'), 'aab')
    mkdirSync(path.join(app, 'intermediates/merged_manifests/release'), { recursive: true })
    writeFileSync(
      path.join(app, 'intermediates/merged_manifests/release/AndroidManifest.xml'),
      '<uses-permission android:name="android.permission.INTERNET" />'
    )
  })
  h.on('keytool -printcert', () => ({ stdout: `Signer #1:\nSHA256: ${signer}\n` }))
  h.on('keytool -list', () => ({ stdout: 'Alias name: upload\nSHA256: AA:BB\n' }))
  h.route('POST https://oauth2.googleapis.com/token', () => ({ json: { access_token: 'AT' } }))
  const edits = `${PLAY}/androidpublisher/v3/applications/app.x/edits`
  let edit = 0
  h.route(`POST ${PLAY}/upload`, () => ({ json: { versionCode: uploaded } }))
  h.route(`POST ${edits}/E2:commit`, () => ({ json: {} }))
  h.route(`POST ${edits}`, () => ({ json: { id: `E${(edit += 1)}` } }))
  h.route(`GET ${edits}/E1/bundles`, () => ({ json: { bundles: existing.map((versionCode) => ({ versionCode })) } }))
  h.route(`PUT ${edits}/E2/tracks/internal`, () => ({ json: {} }))
  h.route(`DELETE ${edits}`, () => ({ text: '' }))
  return { ...h, loaded, credentials, read, seen, root, edits }
}

describe('releaseAndroid', () => {
  it('builds, signs with the upload key, checks, and releases on the track in one edit', async () => {
    const h = harness()
    const { artifact } = await releaseAndroid(h.context, h.loaded, h.credentials, 'done')
    expect(h.read).toEqual([
      'android-upload-keystore',
      'android-upload-password',
      'android-upload-alias',
      'play-service-account',
    ])
    const work = path.dirname(artifact)
    expect(path.basename(work)).toMatch(/^isikk-release-android-/)
    expect(path.basename(artifact)).toBe('app.x-1.0.0-7.aab')
    expect(readFileSync(artifact, 'utf8')).toBe('aab')
    const store = path.join(work, 'upload.p12')
    const androidDir = path.join(work, 'src/apps/mobile/android')
    expect(h.commands()).toEqual([
      'git ls-files -co --exclude-standard -z',
      'npm ci',
      'npx expo prebuild --platform android --clean',
      'npx expo config --json --type public',
      `./gradlew bundleRelease -Pandroid.injected.signing.store.file=${store} -Pandroid.injected.signing.key.alias=upload`,
      `keytool -printcert -jarfile ${artifact}`,
      `keytool -list -v -keystore ${store} -storetype PKCS12 -alias upload -storepass:env ISIKK_RELEASE_STOREPASS`,
    ])
    const gradle = h.calls.find((call) => call.command === './gradlew')!
    expect(gradle.options).toEqual({
      cwd: androidDir,
      env: {
        EXPO_PUBLIC_API: 'https://api',
        'ORG_GRADLE_PROJECT_android.injected.signing.store.password': 'pw',
        'ORG_GRADLE_PROJECT_android.injected.signing.key.password': 'pw',
      },
    })
    for (const call of h.calls.filter((c) => c.command === 'keytool')) {
      expect(call.options).toEqual({
        capture: true,
        env: { EXPO_PUBLIC_API: 'https://api', ISIKK_RELEASE_STOREPASS: 'pw' },
      })
    }
    expect(h.seen.store).toBe('keystore-bytes')
    expect(h.seen.storeMode).toBe(0o600)
    expect(h.requests.map((r) => `${r.method} ${r.url}`)).toEqual([
      'POST https://oauth2.googleapis.com/token',
      `POST ${h.edits}`,
      `GET ${h.edits}/E1/bundles`,
      `DELETE ${h.edits}/E1`,
      `POST ${h.edits}`,
      `POST ${PLAY}/upload/androidpublisher/v3/applications/app.x/edits/E2/bundles?uploadType=media`,
      `PUT ${h.edits}/E2/tracks/internal`,
      `POST ${h.edits}/E2:commit`,
    ])
    expect(Buffer.from(h.requests[5].body as Uint8Array).toString()).toBe('aab')
    expect(JSON.parse(h.requests[6].body as string)).toEqual({
      track: 'internal',
      releases: [{ versionCodes: ['7'], status: 'completed' }],
    })
    expect(h.lines).toEqual([
      `android: built and checked ${artifact}`,
      'android: versionCode 7 of 1.0.0 is on the internal track',
    ])
    await h.context.cleanUp()
    expect(existsSync(store)).toBe(false)
    expect(existsSync(path.join(work, 'src'))).toBe(false)
    expect(existsSync(artifact)).toBe(true)
  })

  it('releases the notes with the bundle, and refuses notes Play would cut before building', async () => {
    const h = harness()
    mkdirSync(path.join(h.root, 'notes'))
    writeFileSync(path.join(h.root, 'notes/en.md'), '## [1.0.0] - 2026-12-21\n- First\n')
    h.loaded.config.notes = { dir: 'notes' }
    await releaseAndroid(h.context, h.loaded, h.credentials, 'done')
    expect(JSON.parse(h.requests[6].body as string).releases[0].releaseNotes).toEqual([
      { language: 'en-US', text: '• First' },
    ])
    const long = harness()
    mkdirSync(path.join(long.root, 'notes'))
    writeFileSync(path.join(long.root, 'notes/en.md'), `## [1.0.0]\n- ${'x'.repeat(600)}\n`)
    long.loaded.config.notes = { dir: 'notes' }
    await expect(releaseAndroid(long.context, long.loaded, long.credentials, 'done')).rejects.toThrow(
      'over the 500 the store takes'
    )
    expect(long.commands().some((command) => command.startsWith('./gradlew'))).toBe(false)
    expect(long.requests).toEqual([])
  })

  it('releases with the configured status', async () => {
    const h = harness()
    h.loaded.config.android!.releaseStatus = 'draft'
    await releaseAndroid(h.context, h.loaded, h.credentials, 'upload')
    expect(JSON.parse(h.requests[6].body as string).releases[0].status).toBe('draft')
  })

  it('stops at a checked bundle with --until build, never reading the service account or calling Play', async () => {
    const h = harness({ existing: [7] })
    const { artifact } = await releaseAndroid(h.context, h.loaded, h.credentials, 'build')
    expect(h.read).not.toContain('play-service-account')
    expect(h.requests).toEqual([])
    expect(h.lines).toEqual([`android: built and checked ${artifact}`])
  })

  it('refuses a versionCode Play has, before building', async () => {
    const h = harness({ existing: [6, 7] })
    await expect(releaseAndroid(h.context, h.loaded, h.credentials, 'done')).rejects.toThrow(
      'Play has versionCode 7 already'
    )
    expect(h.commands().some((command) => command.startsWith('./gradlew'))).toBe(false)
  })

  it('refuses a bundle not signed by the upload key, or asking for a permission not allowed', async () => {
    const h = harness({ signer: 'CC:DD' })
    await expect(releaseAndroid(h.context, h.loaded, h.credentials, 'build')).rejects.toThrow(
      new Error('release: the bundle is signed by CC:DD, not the upload key AA:BB')
    )
    const p = harness()
    p.loaded.config.android!.permissions = []
    await expect(releaseAndroid(p.context, p.loaded, p.credentials, 'build')).rejects.toThrow(
      'asks for android.permission.INTERNET'
    )
  })

  it('refuses to start with a different Node or without the env, and works without an env list', async () => {
    const h = harness()
    writeFileSync(path.join(h.root, '.node-version'), '1')
    await expect(releaseAndroid(h.context, h.loaded, h.credentials, 'done')).rejects.toThrow(
      '.node-version pins Node 1'
    )
    const bare = harness()
    await expect(releaseAndroid({ ...bare.context, env: {} }, bare.loaded, bare.credentials, 'done')).rejects.toThrow(
      'the build needs EXPO_PUBLIC_API set'
    )
    expect(bare.read).toEqual([])
    const noEnv = harness()
    noEnv.loaded.config.env = undefined
    await releaseAndroid(noEnv.context, noEnv.loaded, noEnv.credentials, 'build')
  })
})
