// @vitest-environment node
import { mkdirSync, writeFileSync } from 'fs'
import path from 'path'
import { describe, expect, it, vi } from 'vitest'

import { USAGE, main } from '../../src/release/cli'
import { fake, folder } from './support'

const CONFIG = {
  app: 'apps/mobile',
  ios: { teamId: 'T1', scheme: 'App', profileName: 'Store', appStoreId: '99', testflightGroup: 'QA' },
  android: { track: 'internal', permissions: [] },
  env: ['EXPO_PUBLIC_API'],
  credentials: { service: 'acme-release' },
}

function project(config: unknown = CONFIG) {
  const root = folder({ 'release.config.json': JSON.stringify(config), 'package.json': '{}' })
  return { root, file: path.join(root, 'release.config.json') }
}

const EXPO = {
  version: '1.0.0',
  ios: { bundleIdentifier: 'app.x', buildNumber: '7', infoPlist: { ITSAppUsesNonExemptEncryption: false } },
  android: { package: 'app.x', versionCode: 7 },
}

describe('arguments', () => {
  it('describes itself', () => {
    expect(USAGE).toMatch(/^Usage: isikk-release <ios\|android> \[options\]\n\n {2}--config <file> /)
    for (const option of ['--credentials <source>', '--until <step>', '--dry-run']) expect(USAGE).toContain(option)
  })

  it('prints the usage for -h and --help', async () => {
    for (const flag of ['-h', '--help']) {
      const { context, lines } = fake()
      expect(await main(['ios', flag], context)).toBe(0)
      expect(lines).toEqual([USAGE])
    }
  })

  it('refuses a bad command line with the usage', async () => {
    for (const [argv, problem] of [
      [[], 'name a platform: ios or android'],
      [['ios', 'android'], 'name one platform'],
      [['ios', '--until'], '--until needs a value'],
      [['ios', '--until', 'later'], '--until takes build, upload or done'],
      [['ios', '--credentials', 'vault'], '--credentials takes keychain or env'],
      [['ios', '--config'], '--config needs a value'],
      [['ios', '--fast'], 'unknown argument --fast'],
      [['web'], 'unknown argument web'],
    ] as const) {
      const { context, lines } = fake()
      expect(await main([...argv], context)).toBe(2)
      expect(lines).toEqual([`isikk-release: ${problem}\n\n${USAGE}`])
    }
  })
})

describe('dry run', () => {
  it('checks everything for iOS and prints the plan, building nothing', async () => {
    const { root, file } = project()
    const { context, lines, calls, on, requests } = fake({ env: { EXPO_PUBLIC_API: 'x', NODE_ENV: 'production' } })
    on('npx expo config', () => ({ stdout: JSON.stringify(EXPO) }))
    on('security find-generic-password', () => ({ stdout: 'secret\n' }))
    expect(await main(['ios', '--config', file, '--dry-run'], context)).toBe(0)
    expect(calls.map((call) => [call.command, ...call.args].join(' '))).toEqual([
      ...['git', 'npm', 'npx', 'xcodebuild', 'xcrun', 'xcode-select', 'security', 'codesign', 'plutil', 'unzip'].map(
        (tool) => `which ${tool}`
      ),
      'npx expo config --json --type public',
      'security find-generic-password -s acme-release.asc-api-key -w',
      'security find-generic-password -s acme-release.ios-dist-key -w',
      'security find-generic-password -s acme-release.ios-dist-cert -w',
    ])
    expect(calls[0].options).toEqual({ capture: true })
    expect(calls.at(-4)!.options).toEqual({
      cwd: path.join(root, 'apps/mobile'),
      env: { EXPO_PUBLIC_API: 'x' },
      capture: true,
    })
    expect(requests).toEqual([])
    expect(lines).toEqual([
      'dry run: ios app.x 1.0.0 (7), credentials from keychain',
      '  1. copy the project, npm ci, expo prebuild --platform ios --clean',
      '  2. check App Store Connect has no build 7 of 1.0.0',
      '  3. sign manually with the profile Store for team T1, in a keychain of its own',
      '  4. archive and export the App scheme, then check its signature, entitlements and version',
      '  5. upload with altool',
      "  6. wait for processing, then add it to TestFlight's QA",
    ])
  })

  it('checks the release notes and names their locales in the plan', async () => {
    const { root, file } = project({ ...CONFIG, notes: { dir: 'notes', locales: { en: 'en-US', de: 'de-DE' } } })
    mkdirSync(path.join(root, 'notes'))
    writeFileSync(path.join(root, 'notes/en.md'), '## [1.0.0]\n- One\n')
    writeFileSync(path.join(root, 'notes/de.md'), '## [1.0.0]\n- Eins\n')
    const ios = fake({ env: { EXPO_PUBLIC_API: 'x' } })
    ios.on('npx expo config', () => ({ stdout: JSON.stringify(EXPO) }))
    expect(await main(['ios', '--config', file, '--dry-run'], ios.context)).toBe(0)
    expect(ios.lines.at(-1)).toBe(
      "  6. wait for processing, then set What to Test in en-US, de-DE and add it to TestFlight's QA"
    )
    const env = {
      EXPO_PUBLIC_API: 'x',
      ACME_RELEASE_PLAY_SERVICE_ACCOUNT: '{"service":1}',
      ACME_RELEASE_ANDROID_UPLOAD_KEYSTORE: 'keystore-base64',
      ACME_RELEASE_ANDROID_UPLOAD_PASSWORD: 'upload-password',
      ACME_RELEASE_ANDROID_UPLOAD_ALIAS: 'upload-alias',
    }
    const android = fake({ env, platform: 'linux' })
    android.on('npx expo config', () => ({ stdout: JSON.stringify(EXPO) }))
    expect(await main(['android', '--config', file, '--dry-run'], android.context)).toBe(0)
    expect(android.lines.at(-1)).toBe(
      '  4. upload it and release it on the internal track with release notes in en-US, de-DE'
    )
    writeFileSync(path.join(root, 'notes/de.md'), '## [0.9.0]\n- Alt\n')
    const stale = fake({ env: { EXPO_PUBLIC_API: 'x' } })
    stale.on('npx expo config', () => ({ stdout: JSON.stringify(EXPO) }))
    expect(await main(['ios', '--config', file, '--dry-run'], stale.context)).toBe(1)
    expect(stale.lines).toEqual([`release: ${path.join(root, 'notes/de.md')}: changelog: no section for 1.0.0`])
    const bare = fake({ env: { EXPO_PUBLIC_API: 'x' }, platform: 'linux' })
    bare.on('npx expo config', () => ({ stdout: JSON.stringify(EXPO) }))
    expect(await main(['android', '--config', file, '--dry-run'], bare.context)).toBe(1)
    expect(bare.lines).toEqual([`release: ${path.join(root, 'notes/de.md')}: changelog: no section for 1.0.0`])
  })

  it('leaves out the steps --until skips', async () => {
    const { file } = project()
    for (const [until, last] of [
      ['build', '  3. archive and export the App scheme, then check its signature, entitlements and version'],
      ['upload', '  5. upload with altool'],
    ] as const) {
      const { context, lines, on } = fake({ env: { EXPO_PUBLIC_API: 'x' } })
      on('npx expo config', () => ({ stdout: JSON.stringify(EXPO) }))
      expect(await main(['ios', '--config', file, '--dry-run', '--until', until], context)).toBe(0)
      expect(lines.at(-1)).toBe(last)
    }
  })

  it('checks everything for Android, with env credentials, and skips the service account for --until build', async () => {
    const { file } = project()
    const env = {
      EXPO_PUBLIC_API: 'x',
      ACME_RELEASE_PLAY_SERVICE_ACCOUNT: '{"service":1}',
      ACME_RELEASE_ANDROID_UPLOAD_KEYSTORE: 'keystore-base64',
      ACME_RELEASE_ANDROID_UPLOAD_PASSWORD: 'upload-password',
      ACME_RELEASE_ANDROID_UPLOAD_ALIAS: 'upload-alias',
    }
    const { context, lines, on, calls } = fake({ env, platform: 'linux' })
    on('npx expo config', () => ({ stdout: JSON.stringify(EXPO) }))
    expect(await main(['android', '--config', file, '--dry-run'], context)).toBe(0)
    expect(calls.map((call) => [call.command, ...call.args].join(' '))).toEqual([
      ...['git', 'npm', 'npx', 'java', 'keytool'].map((tool) => `which ${tool}`),
      'npx expo config --json --type public',
    ])
    expect(calls.at(-1)!.options.env).toEqual({ EXPO_PUBLIC_API: 'x' })
    expect(lines).toEqual([
      'dry run: android app.x 1.0.0 (7), credentials from env',
      '  1. check Play has no versionCode 7',
      '  2. copy the project, npm ci, expo prebuild --platform android --clean',
      '  3. gradlew bundleRelease, signed with the upload key, then check its signer and permissions',
      '  4. upload it and release it on the internal track',
    ])
    const build = fake({ env: { ...env, ACME_RELEASE_PLAY_SERVICE_ACCOUNT: '' }, platform: 'linux' })
    build.on('npx expo config', () => ({ stdout: JSON.stringify(EXPO) }))
    expect(await main(['android', '--config', file, '--dry-run', '--until', 'build'], build.context)).toBe(0)
    expect(build.lines.slice(1)).toEqual([
      '  1. copy the project, npm ci, expo prebuild --platform android --clean',
      '  2. gradlew bundleRelease, signed with the upload key, then check its signer and permissions',
    ])
    const missing = fake({ env: { ...env, ACME_RELEASE_PLAY_SERVICE_ACCOUNT: '' }, platform: 'linux' })
    missing.on('npx expo config', () => ({ stdout: JSON.stringify(EXPO) }))
    expect(await main(['android', '--config', file, '--dry-run'], missing.context)).toBe(1)
    expect(missing.lines).toEqual(['release: ACME_RELEASE_PLAY_SERVICE_ACCOUNT is not set'])
  })

  it('names every missing tool, the env, and a Node the project does not pin', async () => {
    const { root, file } = project()
    const tools = fake({ env: { EXPO_PUBLIC_API: 'x' }, platform: 'linux' })
    tools.on('which java', () => {
      throw new Error('1')
    })
    tools.on('which keytool', () => {
      throw new Error('1')
    })
    expect(await main(['android', '--config', file, '--dry-run', '--credentials', 'env'], tools.context)).toBe(1)
    expect(tools.lines).toEqual(['release: this machine has no java, keytool'])
    const env = fake({ platform: 'linux' })
    expect(await main(['android', '--config', file, '--dry-run'], env.context)).toBe(1)
    expect(env.lines).toEqual(['release: the build needs EXPO_PUBLIC_API set'])
    writeFileSync(path.join(root, '.nvmrc'), '1')
    const node = fake({ env: { EXPO_PUBLIC_API: 'x' } })
    expect(await main(['ios', '--config', file, '--dry-run'], node.context)).toBe(1)
    expect(node.lines[0]).toMatch(/^release: \.nvmrc pins Node 1, but this is Node v/)
  })

  it('accepts --until done, and reads every other credential for --until build', async () => {
    const { file } = project()
    const done = fake({ env: { EXPO_PUBLIC_API: 'x' } })
    done.on('npx expo config', () => ({ stdout: JSON.stringify(EXPO) }))
    expect(await main(['ios', '--config', file, '--dry-run', '--until', 'done'], done.context)).toBe(0)
    const build = fake({ platform: 'linux', env: { EXPO_PUBLIC_API: 'x' } })
    build.on('npx expo config', () => ({ stdout: JSON.stringify(EXPO) }))
    expect(await main(['android', '--config', file, '--dry-run', '--until', 'build'], build.context)).toBe(1)
    expect(build.lines).toEqual(['release: ACME_RELEASE_ANDROID_UPLOAD_KEYSTORE is not set'])
  })

  it('works without an env list', async () => {
    const { file } = project({ ...CONFIG, env: undefined })
    const { context, on } = fake({ platform: 'linux', env: {} })
    on('npx expo config', () => ({ stdout: JSON.stringify(EXPO) }))
    expect(
      await main(['android', '--config', file, '--dry-run', '--until', 'build', '--credentials', 'keychain'], context)
    ).toBe(0)
  })
})

describe('a release', () => {
  it('reads release.config.json from the working folder by default, and fails with its message', async () => {
    const { root } = project()
    const cwd = vi.spyOn(process, 'cwd').mockReturnValue(root)
    try {
      const { context, lines } = fake({ platform: 'linux' })
      const cleanUp = vi.spyOn(context, 'cleanUp')
      expect(await main(['ios'], context)).toBe(1)
      expect(lines).toEqual(['release: iOS builds need a Mac'])
      expect(cleanUp).toHaveBeenCalledOnce()
    } finally {
      cwd.mockRestore()
    }
  })

  it('names a missing config, and a non-Error failure', async () => {
    const { context, lines } = fake()
    expect(await main(['ios', '--config', '/no/such/release.config.json'], context)).toBe(1)
    expect(lines[0]).toMatch(/ENOENT/)
    const { file } = project()
    const odd = fake({ platform: 'linux' })
    odd.on('git', () => {
      throw 'not an error' // eslint-disable-line no-throw-literal
    })
    odd.context.env = {
      EXPO_PUBLIC_API: 'x',
      ACME_RELEASE_ANDROID_UPLOAD_KEYSTORE: 'keystore-base64',
      ACME_RELEASE_ANDROID_UPLOAD_PASSWORD: 'upload-password',
      ACME_RELEASE_ANDROID_UPLOAD_ALIAS: 'upload-alias',
    }
    expect(await main(['android', '--config', file, '--until', 'build'], odd.context)).toBe(1)
    expect(odd.lines).toEqual(['not an error'])
  })

  it('runs the platform with the chosen credentials and reports the artifact', async () => {
    const { file } = project()
    const { context, lines, on, calls } = fake({ env: { EXPO_PUBLIC_API: 'x' }, platform: 'darwin' })
    on('security find-generic-password', ({ args }) => ({
      stdout: args[2].endsWith('keystore') ? Buffer.from('keystore').toString('base64') : `value-of-${args[2]}`,
    }))
    on('git ls-files', () => ({ stdout: 'package.json\0' }))
    on('npx expo config', () => ({ stdout: JSON.stringify(EXPO) }))
    on('./gradlew', ({ options }) => {
      const app = path.join(options.cwd!, 'app/build')
      mkdirSync(path.join(app, 'outputs/bundle/release'), { recursive: true })
      writeFileSync(path.join(app, 'outputs/bundle/release/app-release.aab'), 'aab')
      mkdirSync(path.join(app, 'intermediates/merged_manifests/release'), { recursive: true })
      writeFileSync(path.join(app, 'intermediates/merged_manifests/release/AndroidManifest.xml'), '')
    })
    on('keytool', () => ({ stdout: 'SHA256: AA\n' }))
    expect(await main(['android', '--config', file, '--until', 'build'], context)).toBe(0)
    expect(calls[0].args).toEqual(['find-generic-password', '-s', 'acme-release.android-upload-keystore', '-w'])
    expect(lines.at(-1)).toMatch(/^isikk-release: done - .*app\.x-1\.0\.0-7\.aab$/)
  })
})

describe('the bin', () => {
  it('runs main on the arguments after node and the script, and cleans up then exits 130 on a signal', async () => {
    const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true)
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never)
    const before = { SIGINT: process.listenerCount('SIGINT'), SIGTERM: process.listenerCount('SIGTERM') }
    vi.spyOn(process, 'argv', 'get').mockReturnValue(['web', 'web'])
    await import('../../src/release/bin')
    await vi.waitFor(() => expect(process.exitCode).toBe(2))
    expect(stderr).toHaveBeenCalledWith(`isikk-release: name a platform: ios or android\n\n${USAGE}\n`)
    expect(process.listenerCount('SIGINT')).toBe(before.SIGINT + 1)
    expect(process.listenerCount('SIGTERM')).toBe(before.SIGTERM + 1)
    process.emit('SIGTERM')
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(130))
    expect(process.listenerCount('SIGTERM')).toBe(before.SIGTERM)
    process.emit('SIGINT')
    await vi.waitFor(() => expect(exit).toHaveBeenCalledTimes(2))
    process.exitCode = 0
    vi.restoreAllMocks()
  })
})
