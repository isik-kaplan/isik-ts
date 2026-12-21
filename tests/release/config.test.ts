// @vitest-environment node
import { existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, symlinkSync, writeFileSync } from 'fs'
import path from 'path'
import { describe, expect, it } from 'vitest'

import { appIdentity, loadReleaseConfig } from '../../src/release/config'
import { checkEnv, checkNode, prepare, scratchCopy } from '../../src/release/workspace'
import { fake, folder } from './support'

const IOS = { teamId: 'T', scheme: 'App', profileName: 'P', appStoreId: '1', testflightGroup: 'Internal' }

describe('loadReleaseConfig notes', () => {
  const base = { app: 'x', credentials: { service: 's' }, android: { track: 't', permissions: [] } }
  async function load(notes: unknown) {
    const dir = folder({ 'c.json': JSON.stringify({ ...base, notes }) })
    return await loadReleaseConfig(path.join(dir, 'c.json'), 'android')
  }

  it('takes a notes folder with or without locales', async () => {
    expect((await load({ dir: 'n' })).config.notes).toEqual({ dir: 'n' })
    expect((await load({ dir: 'n', locales: { en: 'en-GB' } })).config.notes).toEqual({
      dir: 'n',
      locales: { en: 'en-GB' },
    })
  })

  it('names a notes option without a folder, or with locales that are not a map of names', async () => {
    for (const [notes, missing] of [
      [{}, 'notes.dir'],
      [{ dir: '' }, 'notes.dir'],
      [null, 'notes.dir'],
      [{ dir: 'n', locales: null }, 'notes.locales'],
      [{ dir: 'n', locales: 'en-US' }, 'notes.locales'],
      [{ dir: 'n', locales: ['en-US'] }, 'notes.locales'],
      [{ dir: 'n', locales: { en: '' } }, 'notes.locales'],
      [{ dir: 'n', locales: { en: 'en-US', de: 1 } }, 'notes.locales'],
      [{ locales: [] }, 'notes.dir, notes.locales'],
    ] as const) {
      await expect(load(notes)).rejects.toThrow(new RegExp(`is missing ${missing.replace('.', '\\.')}$`))
    }
  })
})

describe('loadReleaseConfig', () => {
  it('loads a complete config, with its folder as the root', async () => {
    const dir = folder({
      'release.config.json': JSON.stringify({
        app: 'apps/mobile',
        ios: IOS,
        android: { track: 'internal', permissions: [] },
        credentials: { service: 's' },
      }),
    })
    const file = path.join(dir, 'release.config.json')
    for (const platform of ['ios', 'android'] as const) {
      const loaded = await loadReleaseConfig(file, platform)
      expect(loaded.root).toBe(dir)
      expect(loaded.config.app).toBe('apps/mobile')
    }
  })

  it('names every missing field for the platform', async () => {
    const dir = folder({
      'a.json': JSON.stringify({ app: '', ios: { ...IOS, scheme: '' }, credentials: {} }),
      'b.json': JSON.stringify({ app: 'x', credentials: { service: 's' }, android: { track: 'internal' } }),
      'c.json': JSON.stringify({ app: 'x', credentials: { service: 's' } }),
      'e.json': JSON.stringify({ app: 'x', android: { track: 't', permissions: [] } }),
      'd.json': JSON.stringify({ app: 'x', credentials: { service: 's' }, ios: { ...IOS, teamId: 3 } }),
    })
    await expect(loadReleaseConfig(path.join(dir, 'a.json'), 'ios')).rejects.toThrow(
      new Error(`release: ${path.join(dir, 'a.json')} is missing app, credentials.service, ios.scheme`)
    )
    await expect(loadReleaseConfig(path.join(dir, 'b.json'), 'android')).rejects.toThrow(
      'is missing android.permissions'
    )
    await expect(loadReleaseConfig(path.join(dir, 'c.json'), 'android')).rejects.toThrow(
      'is missing android.track, android.permissions'
    )
    await expect(loadReleaseConfig(path.join(dir, 'c.json'), 'ios')).rejects.toThrow(
      'is missing ios.teamId, ios.scheme, ios.profileName, ios.appStoreId, ios.testflightGroup'
    )
    await expect(loadReleaseConfig(path.join(dir, 'd.json'), 'ios')).rejects.toThrow(/is missing ios\.teamId$/)
    await expect(loadReleaseConfig(path.join(dir, 'e.json'), 'android')).rejects.toThrow(
      /is missing credentials\.service$/
    )
  })
})

describe('appIdentity', () => {
  const expo = (config: unknown) => {
    const harness = fake()
    harness.on('npx expo config', () => ({ stdout: JSON.stringify(config) }))
    return harness
  }

  it("reads the iOS bundle id, version, build number and encryption answer, with the build's env", async () => {
    const { context, calls } = expo({
      version: '1.2.0',
      ios: { bundleIdentifier: 'app.x', buildNumber: '7', infoPlist: { ITSAppUsesNonExemptEncryption: false } },
    })
    expect(await appIdentity(context, '/app', 'ios', { A: '1' })).toEqual({
      id: 'app.x',
      version: '1.2.0',
      build: '7',
      encryption: false,
    })
    expect(calls[0]).toEqual({
      command: 'npx',
      args: ['expo', 'config', '--json', '--type', 'public'],
      options: { cwd: '/app', env: { A: '1' }, capture: true },
    })
  })

  it('reads the Android package and versionCode', async () => {
    const { context } = expo({ version: '1.2.0', android: { package: 'app.x', versionCode: 0 } })
    expect(await appIdentity(context, '/app', 'android', {})).toEqual({ id: 'app.x', version: '1.2.0', build: '0' })
  })

  it('names what the app config leaves out', async () => {
    await expect(appIdentity(expo({}).context, '/a', 'ios', {})).rejects.toThrow(
      new Error('release: the app config sets no ios.bundleIdentifier, version, ios.buildNumber')
    )
    await expect(appIdentity(expo({ ios: {} }).context, '/a', 'ios', {})).rejects.toThrow(
      'sets no ios.bundleIdentifier, version, ios.buildNumber'
    )
    await expect(appIdentity(expo({}).context, '/a', 'android', {})).rejects.toThrow('sets no android.package, version')
    await expect(appIdentity(expo({ android: {} }).context, '/a', 'android', {})).rejects.toThrow(
      new Error('release: the app config sets no android.package, version, android.versionCode')
    )
    await expect(
      appIdentity(expo({ version: '1', android: { package: 'p' } }).context, '/a', 'android', {})
    ).rejects.toThrow(/sets no android\.versionCode$/)
  })

  it('refuses an iOS app that does not answer the encryption question', async () => {
    for (const ios of [
      { bundleIdentifier: 'a', buildNumber: '1' },
      { bundleIdentifier: 'a', buildNumber: '1', infoPlist: {} },
      { bundleIdentifier: 'a', buildNumber: '1', infoPlist: { ITSAppUsesNonExemptEncryption: 'NO' } },
    ]) {
      await expect(appIdentity(expo({ version: '1', ios }).context, '/a', 'ios', {})).rejects.toThrow(
        new Error(
          'release: the app config must declare ios.infoPlist.ITSAppUsesNonExemptEncryption - App Store Connect asks ' +
            'for it on every build, and only you can answer it'
        )
      )
    }
    const answered = { bundleIdentifier: 'a', buildNumber: '1', infoPlist: { ITSAppUsesNonExemptEncryption: true } }
    expect((await appIdentity(expo({ version: '1', ios: answered }).context, '/a', 'ios', {})).encryption).toBe(true)
  })
})

describe('checkNode', () => {
  it('passes a matching major, or no pin, or a pin that is not a number', async () => {
    await checkNode(folder({ '.nvmrc': 'v24.1.0\n' }), 'v24.3.0')
    await checkNode(folder({ '.node-version': '24' }), 'v24.0.0')
    await checkNode(folder({ '.nvmrc': 'lts/*' }), 'v20.0.0')
    await checkNode(folder({ '.nvmrc': 'iron-24' }), 'v20.0.0')
    await checkNode(folder({ '.nvmrc': '24' }), '24.1.0')
    await checkNode(folder(), 'v20.0.0')
  })

  it('refuses another major, reading .nvmrc before .node-version', async () => {
    await expect(checkNode(folder({ '.nvmrc': '24' }), 'v22.11.0')).rejects.toThrow(
      new Error('release: .nvmrc pins Node 24, but this is Node v22.11.0')
    )
    await expect(checkNode(folder({ '.node-version': 'v24' }), 'v2.4.0')).rejects.toThrow(
      'release: .node-version pins Node 24, but this is Node v2.4.0'
    )
    await checkNode(folder({ '.nvmrc': '20', '.node-version': '24' }), 'v20.1.0')
    await expect(checkNode(folder({ '.nvmrc': ' 2' }), 'v20.1.0')).rejects.toThrow('pins Node 2,')
    await expect(checkNode(folder({ '.nvmrc': '24' }), 'x24')).rejects.toThrow('pins Node 24, but this is Node x24')
    await expect(checkNode(folder({ '.nvmrc': '24' }), 'x')).rejects.toThrow('but this is Node x')
  })
})

describe('checkEnv', () => {
  it('names every needed env value that is missing or empty', () => {
    checkEnv({ A: '1' }, ['A'])
    checkEnv({}, [])
    expect(() => checkEnv({ A: '' }, ['A', 'B', 'C'])).toThrow(new Error('release: the build needs A, B, C set'))
  })
})

describe('scratchCopy', () => {
  it("copies git's files, symlinks as symlinks, skipping a deleted one", async () => {
    const root = folder({ 'package.json': '{}', 'apps/mobile/app.json': 'a' })
    symlinkSync('apps', path.join(root, 'link'))
    const into = path.join(folder(), 'scratch')
    const { context, calls, on } = fake()
    on('git ls-files', () => ({ stdout: 'package.json\0apps/mobile/app.json\0gone.txt\0link\0' }))
    await scratchCopy(context, root, into)
    expect(calls[0]).toEqual({
      command: 'git',
      args: ['ls-files', '-co', '--exclude-standard', '-z'],
      options: { cwd: root, capture: true },
    })
    expect(readFileSync(path.join(into, 'apps/mobile/app.json'), 'utf8')).toBe('a')
    expect(readFileSync(path.join(into, 'package.json'), 'utf8')).toBe('{}')
    expect(lstatSync(path.join(into, 'link')).isSymbolicLink()).toBe(true)
    expect(readlinkSync(path.join(into, 'link'))).toBe('apps')
    expect(existsSync(path.join(into, 'gone.txt'))).toBe(false)
  })
})

describe('prepare', () => {
  it('installs, builds the workspace packages when there is a script, and prebuilds', async () => {
    const scratch = folder({ 'package.json': JSON.stringify({ scripts: { 'build:packages': 'x' } }) })
    const { context, calls } = fake()
    await prepare(context, scratch, 'apps/mobile', 'ios', { A: '1' })
    expect(calls).toEqual([
      { command: 'npm', args: ['ci'], options: { cwd: scratch, env: { A: '1' } } },
      { command: 'npm', args: ['run', 'build:packages'], options: { cwd: scratch, env: { A: '1' } } },
      {
        command: 'npx',
        args: ['expo', 'prebuild', '--platform', 'ios', '--clean'],
        options: { cwd: path.join(scratch, 'apps/mobile'), env: { A: '1' } },
      },
    ])
  })

  it('skips the packages build without the script', async () => {
    for (const pkg of [{}, { scripts: { build: 'x' } }]) {
      const scratch = folder({ 'package.json': JSON.stringify(pkg) })
      const { context, commands } = fake()
      await prepare(context, scratch, 'app', 'android', {})
      expect(commands()).toEqual(['npm ci', 'npx expo prebuild --platform android --clean'])
    }
    const dir = folder()
    mkdirSync(path.join(dir, 'x'))
    writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ scripts: { 'build:packages': '' } }))
    const { context, commands } = fake()
    await prepare(context, dir, 'app', 'android', {})
    expect(commands()).toContain('npm run build:packages')
  })
})
