// @vitest-environment node
import { X509Certificate } from 'crypto'
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'fs'
import path from 'path'
import { describe, expect, it } from 'vitest'

import { ASC } from '../../src/release/appstore'
import type { LoadedConfig } from '../../src/release/config'
import {
  checkEntitlements,
  checkSignature,
  exportOptions,
  patchSigning,
  profileDirs,
  releaseIos,
  wwdrCertificates,
} from '../../src/release/ios'
import { certificate, ecKey, fake, folder } from './support'

const PBX = `/* Begin XCBuildConfiguration section */
\t\tA /* Debug */ = {
\t\t\tisa = XCBuildConfiguration;
\t\t\tbuildSettings = {
\t\t\t\tCODE_SIGN_ENTITLEMENTS = App/App.entitlements;
\t\t\t\tCODE_SIGN_IDENTITY = "iPhone Developer";
\t\t\t\t"CODE_SIGN_IDENTITY[sdk=iphoneos*]" = "iPhone Developer";
\t\t\t\tCODE_SIGN_STYLE = Automatic;
\t\t\t\tDEVELOPMENT_TEAM = OLD;
\t\t\t\tPROVISIONING_PROFILE_SPECIFIER = "";
\t\t\t\tPRODUCT_BUNDLE_IDENTIFIER = app.x;
\t\t\t\tCODE_SIGN_STYLE_EXTRA = keep;
\t\t\t};
\t\t\tname = Debug;
\t\t};
\t\tB /* Release */ = {
\t\t\tbuildSettings = {
\t\t\t\tPRODUCT_BUNDLE_IDENTIFIER = "app.x";
\t\t\t};
\t\t};
\t\tC /* Pods */ = {
\t\t\tbuildSettings = {
\t\t\t\tCODE_SIGN_STYLE = Automatic;
\t\t\t\tPRODUCT_BUNDLE_IDENTIFIER = app.x.extension;
\t\t\t};
\t\t};
\t\tD = {
\t\t\tbuildSettings = {
\t\t\t\tPRODUCT_BUNDLE_IDENTIFIER = appXx;
\t\t\t};
\t\t};
`

describe('patchSigning', () => {
  it("switches the app target's configurations to manual signing, and only them", () => {
    const patched = patchSigning(PBX, 'app.x', 'TEAM1', 'App Store Profile')
    const signing = [
      '\t\t\t\tCODE_SIGN_STYLE = Manual;',
      '\t\t\t\tDEVELOPMENT_TEAM = TEAM1;',
      '\t\t\t\tPROVISIONING_PROFILE_SPECIFIER = "App Store Profile";',
      '\t\t\t\t"CODE_SIGN_IDENTITY[sdk=iphoneos*]" = "Apple Distribution";',
    ].join('\n')
    expect(patched).toBe(
      PBX.replace(
        /\t\t\t\tCODE_SIGN_IDENTITY = [^\n]*\n[\s\S]*?PROVISIONING_PROFILE_SPECIFIER = "";\n\t\t\t\tPRODUCT_BUNDLE_IDENTIFIER = app.x;\n\t\t\t\tCODE_SIGN_STYLE_EXTRA = keep;/,
        `\t\t\t\tPRODUCT_BUNDLE_IDENTIFIER = app.x;\n\t\t\t\tCODE_SIGN_STYLE_EXTRA = keep;\n${signing}`
      ).replace(
        '\t\t\t\tPRODUCT_BUNDLE_IDENTIFIER = "app.x";\n',
        `\t\t\t\tPRODUCT_BUNDLE_IDENTIFIER = "app.x";\n${signing}\n`
      )
    )
  })

  it('refuses a project with no configuration for the bundle id', () => {
    expect(() => patchSigning(PBX, 'app.y', 'T', 'P')).toThrow(
      new Error('release: no build configuration in the Xcode project builds app.y')
    )
  })
})

describe('exportOptions', () => {
  it('exports for App Store Connect, signed manually, escaping its values', () => {
    expect(exportOptions('app.x', 'T&1', 'P<1>')).toBe(`<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>method</key><string>app-store-connect</string>
  <key>signingStyle</key><string>manual</string>
  <key>signingCertificate</key><string>Apple Distribution</string>
  <key>teamID</key><string>T&amp;1</string>
  <key>provisioningProfiles</key>
  <dict><key>app.x</key><string>P&lt;1&gt;</string></dict>
  <key>uploadSymbols</key><true/>
  <key>manageAppVersionAndBuildNumber</key><false/>
</dict>
</plist>
`)
  })
})

describe('checks on the exported app', () => {
  const signed = 'Executable=/x\nAuthority=Apple Distribution: Acme (T1)\nAuthority=Apple WWDR\nTeamIdentifier=T1\n'

  it('passes Apple Distribution for the team, and refuses anything else', () => {
    checkSignature(signed, 'T1')
    expect(() => checkSignature(signed.replace('Apple Distribution', 'Apple Development'), 'T1')).toThrow(
      new Error(
        `release: the app is not signed with Apple Distribution for team T1:\n${signed.replace('Apple Distribution', 'Apple Development').trim()}`
      )
    )
    expect(() => checkSignature(signed, 'T')).toThrow('for team T:')
    expect(() => checkSignature(` ${signed.slice(14)}`, 'T1')).toThrow()
    expect(() => checkSignature('Authority=Apple Distribution: \nTeamIdentifier=T1', 'T1')).toThrow()
  })

  it('passes a production push entitlement or none, and refuses development', () => {
    checkEntitlements('<key>aps-environment</key>\n\t<string>production</string>')
    checkEntitlements('<key>other</key><string>development</string>')
    expect(() => checkEntitlements('<key>aps-environment</key><string>development</string>')).toThrow(
      new Error("release: the app's aps-environment is development, not production")
    )
    expect(() => checkEntitlements('<key>aps-environment</key><string></string>')).toThrow('is , not')
    expect(() => checkEntitlements('<key>aps-environment</key>\n\t<string>development</string>')).toThrow('development')
  })

  it("knows both of Xcode's profile folders", () => {
    expect(profileDirs('/h')).toEqual([
      '/h/Library/MobileDevice/Provisioning Profiles',
      '/h/Library/Developer/Xcode/UserData/Provisioning Profiles',
    ])
  })
})

/** An Xcode whose DVTFoundation ships `certs`; resolves `xcode-select -p`. */
function xcode(certs: string[]) {
  const root = folder()
  const resources = path.join(root, 'Contents/SharedFrameworks/DVTFoundation.framework/Versions/A/Resources')
  mkdirSync(resources, { recursive: true })
  for (const name of certs) writeFileSync(path.join(resources, name), name)
  mkdirSync(path.join(root, 'Contents/Developer'), { recursive: true })
  return { developer: `${path.join(root, 'Contents/Developer')}\n`, resources }
}

describe('wwdrCertificates', () => {
  it("lists Xcode's WWDR intermediates, and fails without one", async () => {
    const { developer, resources } = xcode([
      'AppleWWDRCA-2030.cer',
      'XAppleWWDRCA.cer',
      'AppleWWDRCA.cer.bak',
      'AppleWWDRCAG3.cer',
      'Other.cer',
      'AppleWWDRCA.pem',
    ])
    const { context, on } = fake()
    on('xcode-select -p', () => ({ stdout: developer }))
    expect(
      (await wwdrCertificates(context)).map((file) => path.relative(resources, path.resolve(file))).sort()
    ).toEqual(['AppleWWDRCA-2030.cer', 'AppleWWDRCAG3.cer'])
    const empty = fake()
    const bare = xcode([])
    empty.on('xcode-select', () => ({ stdout: bare.developer }))
    await expect(wwdrCertificates(empty.context)).rejects.toThrow(/^release: Xcode ships no Apple WWDR certificate in /)
    const missing = fake()
    missing.on('xcode-select', () => ({ stdout: '/nowhere/Developer' }))
    await expect(wwdrCertificates(missing.context)).rejects.toThrow('/nowhere/SharedFrameworks/DVTFoundation')
  })
})

const { key: DIST_KEY, cert: DIST_CERT } = certificate()
const ASC_KEY = { issuer_id: 'ISS', key_id: 'KID', private_key: ecKey() }

/** A project, credentials, and a fake Mac and App Store Connect that release it. */
function harness({ processing = ['VALID'], existing = false, apsEnvironment = 'production', version = '1.0.0' } = {}) {
  const root = folder({ 'package.json': JSON.stringify({ scripts: {} }), 'apps/mobile/app.json': '{}' })
  const loaded: LoadedConfig = {
    root,
    config: {
      app: 'apps/mobile',
      ios: { teamId: 'T1', scheme: 'App', profileName: 'Store', appStoreId: '99', testflightGroup: 'QA' },
      env: ['EXPO_PUBLIC_API'],
      credentials: { service: 'acme-release' },
    },
  }
  const secrets: Record<string, string> = {
    'asc-api-key': JSON.stringify(ASC_KEY),
    'ios-dist-key': DIST_KEY,
    'ios-dist-cert': DIST_CERT,
  }
  const read: string[] = []
  const credentials = async (item: string) => {
    read.push(item)
    return secrets[item]
  }
  const { developer } = xcode(['AppleWWDRCAG3.cer'])
  const h = fake({ env: { EXPO_PUBLIC_API: 'https://api', NODE_ENV: 'production', ACME_RELEASE_X: 's', PATH: '/bin' } })
  const seen: Record<string, unknown> = {}
  h.on('git ls-files', () => ({ stdout: 'package.json\0apps/mobile/app.json\0' }))
  h.on('npx expo config', () => ({
    stdout: JSON.stringify({
      version: '1.0.0',
      ios: { bundleIdentifier: 'app.x', buildNumber: '7', infoPlist: { ITSAppUsesNonExemptEncryption: false } },
    }),
  }))
  h.on('npx expo prebuild', ({ options }) => {
    const ios = path.join(options.cwd!, 'ios')
    mkdirSync(path.join(ios, 'App.xcworkspace'), { recursive: true })
    mkdirSync(path.join(ios, 'App.xcodeproj'), { recursive: true })
    writeFileSync(path.join(ios, 'App.xcodeproj/project.pbxproj'), PBX)
    mkdirSync(path.join(ios, 'Pods.xcodeproj'), { recursive: true })
  })
  h.on('security list-keychains -d user -s', () => {})
  h.on('security list-keychains', () => ({
    stdout: '    "/Users/a/login.keychain-db"\n    "/Library/System.keychain"\n',
  }))
  h.on('security import', ({ args }) => {
    seen[path.basename(args[1])] = readFileSync(args[1])
    seen[`${path.basename(args[1])}:mode`] = statSync(args[1]).mode & 0o777
  })
  h.on('xcode-select -p', () => ({ stdout: developer }))
  h.on('xcodebuild -exportArchive', ({ args }) => {
    const out = args[args.indexOf('-exportPath') + 1]
    mkdirSync(out, { recursive: true })
    writeFileSync(path.join(out, 'A-Summary.plist'), 'summary')
    writeFileSync(path.join(out, 'App.ipa'), 'ipa')
  })
  h.on('unzip', ({ args }) => {
    mkdirSync(path.join(args[args.indexOf('-d') + 1], 'Payload/App.app'), { recursive: true })
    writeFileSync(path.join(args[args.indexOf('-d') + 1], 'Payload/A.txt'), '')
  })
  h.on('codesign -dvv', () => ({ stderr: 'Authority=Apple Distribution: Acme (T1)\nTeamIdentifier=T1\n' }))
  h.on('codesign -d --entitlements', () => ({
    stdout: `<key>aps-environment</key><string>${apsEnvironment}</string>`,
  }))
  h.on('plutil -extract CFBundleShortVersionString', () => ({ stdout: `${version}\n` }))
  h.on('plutil -extract CFBundleVersion', () => ({ stdout: '7\n' }))
  h.on('xcrun altool', ({ options }) => {
    const dir = options.env!.API_PRIVATE_KEYS_DIR!
    const p8 = path.join(dir, 'AuthKey_KID.p8')
    seen.p8 = readFileSync(p8, 'utf8')
    seen.p8mode = statSync(p8).mode & 0o777
    seen.keysDir = dir
    seen.keysMode = statSync(dir).mode & 0o777
  })
  let checks = 0
  h.route(`GET ${ASC}/v1/builds/B7/betaBuildLocalizations`, () => ({ json: { data: [] } }))
  h.route(`POST ${ASC}/v1/betaBuildLocalizations`, () => ({ json: {} }))
  h.route(`GET ${ASC}/v1/builds`, () => {
    checks += 1
    if (checks === 1) return { json: { data: existing ? [{ id: 'OLD' }] : [] } }
    return { json: { data: [{ id: 'B7', attributes: { processingState: processing.shift() } }] } }
  })
  h.route(`GET ${ASC}/v1/profiles`, () => ({
    json: {
      data: [
        {
          attributes: {
            profileState: 'ACTIVE',
            uuid: 'UUID-1',
            profileContent: Buffer.from('profile').toString('base64'),
          },
        },
      ],
    },
  }))
  h.route(`GET ${ASC}/v1/betaGroups`, () => ({ json: { data: [{ id: 'G', attributes: { isInternalGroup: false } }] } }))
  h.route(`POST ${ASC}/v1/betaGroups/G/relationships/builds`, () => ({ text: '' }))
  return { ...h, loaded, credentials, read, seen, root }
}

describe('releaseIos', () => {
  it('builds, signs, checks, uploads, waits and adds the build to TestFlight, then cleans up', async () => {
    const h = harness({ processing: ['PROCESSING', 'VALID'] })
    const { artifact } = await releaseIos(h.context, h.loaded, h.credentials, 'done')
    expect(h.read).toEqual(['asc-api-key', 'ios-dist-key', 'ios-dist-cert'])
    const work = path.dirname(artifact)
    expect(path.basename(work)).toMatch(/^isikk-release-ios-/)
    expect(path.basename(artifact)).toBe('App-1.0.0-7.ipa')
    expect(readFileSync(artifact, 'utf8')).toBe('ipa')
    const scratch = path.join(work, 'src')
    const app = path.join(scratch, 'apps/mobile')
    const keychain = path.join(work, 'release.keychain-db')
    const archive = path.join(work, 'App.xcarchive')
    const password = h.calls.find((call) => call.args[0] === 'create-keychain')!.args[2]
    expect(password).toMatch(/^[0-9a-f]{48}$/)
    expect(h.commands()).toEqual([
      'git ls-files -co --exclude-standard -z',
      'npm ci',
      'npx expo prebuild --platform ios --clean',
      'npx expo config --json --type public',
      'security list-keychains -d user',
      `security create-keychain -p ${password} ${keychain}`,
      `security set-keychain-settings -lut 21600 ${keychain}`,
      `security unlock-keychain -p ${password} ${keychain}`,
      `security import ${path.join(work, 'dist-key.pem')} -k ${keychain} -f openssl -t priv -T /usr/bin/codesign`,
      `security import ${path.join(work, 'dist-cert.cer')} -k ${keychain} -t cert -T /usr/bin/codesign`,
      'xcode-select -p',
      expect.stringMatching(new RegExp(`^security import .*AppleWWDRCAG3\\.cer -k ${keychain} -t cert$`)),
      `security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k ${password} ${keychain}`,
      `security list-keychains -d user -s ${keychain} /Users/a/login.keychain-db /Library/System.keychain`,
      `xcodebuild -workspace ${path.join(app, 'ios/App.xcworkspace')} -scheme App -configuration Release -destination generic/platform=iOS -archivePath ${archive} archive OTHER_CODE_SIGN_FLAGS=--keychain ${keychain}`,
      `xcodebuild -exportArchive -archivePath ${archive} -exportPath ${path.join(work, 'export')} -exportOptionsPlist ${path.join(work, 'ExportOptions.plist')}`,
      `unzip -q ${artifact} -d ${path.join(work, 'ipa')}`,
      `codesign -dvv ${path.join(work, 'ipa/Payload/App.app')}`,
      `codesign -d --entitlements - --xml ${path.join(work, 'ipa/Payload/App.app')}`,
      `plutil -extract CFBundleShortVersionString raw -o - ${path.join(work, 'ipa/Payload/App.app/Info.plist')}`,
      `plutil -extract CFBundleVersion raw -o - ${path.join(work, 'ipa/Payload/App.app/Info.plist')}`,
      `xcrun altool --upload-app -f ${artifact} -t ios --apiKey KID --apiIssuer ISS`,
    ])
    const env = { EXPO_PUBLIC_API: 'https://api', PATH: '/bin' }
    for (const call of h.calls.filter((c) => ['npm', 'npx', 'xcodebuild'].includes(c.command))) {
      expect(call.options.env).toEqual(env)
    }
    expect(h.calls.find((c) => c.command === 'xcrun')!.options.env).toEqual({
      ...env,
      API_PRIVATE_KEYS_DIR: path.join(work, 'private_keys'),
    })
    for (const call of h.calls.filter((c) => c.command === 'xcodebuild'))
      expect(call.options.cwd).toBe(path.join(app, 'ios'))
    for (const call of h.calls.filter((c) =>
      ['security', 'codesign', 'plutil', 'xcode-select', 'git'].includes(c.command)
    )) {
      expect(call.options.capture).toBe(true)
    }

    expect(h.seen['dist-key.pem']!.toString()).toMatch(/^-----BEGIN RSA PRIVATE KEY-----/)
    expect(Buffer.compare(h.seen['dist-cert.cer'] as Buffer, new X509Certificate(DIST_CERT).raw)).toBe(0)
    expect(existsSync(path.join(work, 'dist-key.pem'))).toBe(false)
    expect(h.seen.p8).toBe(ASC_KEY.private_key)
    expect(h.seen.p8mode).toBe(0o600)
    expect(h.seen.keysMode).toBe(0o700)
    expect(h.seen['dist-key.pem:mode']).toBe(0o600)
    expect(existsSync(h.seen.keysDir as string)).toBe(false)
    const pbx = readFileSync(path.join(app, 'ios/App.xcodeproj/project.pbxproj'), 'utf8')
    expect(pbx).toBe(patchSigning(PBX, 'app.x', 'T1', 'Store'))
    expect(readFileSync(path.join(work, 'ExportOptions.plist'), 'utf8')).toBe(exportOptions('app.x', 'T1', 'Store'))
    for (const dir of profileDirs(h.context.home)) {
      expect(readFileSync(path.join(dir, 'UUID-1.mobileprovision'), 'utf8')).toBe('profile')
    }
    expect(h.requests.map((r) => `${r.method} ${r.url.split('?')[0]}`)).toEqual([
      `GET ${ASC}/v1/builds`,
      `GET ${ASC}/v1/profiles`,
      `GET ${ASC}/v1/builds`,
      `GET ${ASC}/v1/builds`,
      `GET ${ASC}/v1/betaGroups`,
      `POST ${ASC}/v1/betaGroups/G/relationships/builds`,
    ])
    expect(h.requests[0].url).toContain('filter[app]=99&filter[version]=7&filter[preReleaseVersion.version]=1.0.0')
    expect(h.requests[1].url).toContain('filter[name]=Store')
    expect(h.requests[4].url).toContain('filter[name]=QA')
    expect(h.requests[5].body).toBe(JSON.stringify({ data: [{ type: 'builds', id: 'B7' }] }))
    expect(h.lines).toEqual([
      `ios: built and checked ${artifact}`,
      'ios: uploaded build 7',
      'ios: build 7 is PROCESSING, checking again',
      'ios: build 7 of 1.0.0 is on TestFlight in QA',
    ])

    h.calls.length = 0
    await h.context.cleanUp()
    expect(h.commands()).toEqual([
      'security list-keychains -d user -s /Users/a/login.keychain-db /Library/System.keychain',
      `security delete-keychain ${keychain}`,
    ])
    for (const dir of profileDirs(h.context.home))
      expect(existsSync(path.join(dir, 'UUID-1.mobileprovision'))).toBe(false)
    expect(existsSync(scratch)).toBe(false)
    expect(existsSync(artifact)).toBe(true)
  })

  it('sets What to Test from the release notes once processed, before the group', async () => {
    const h = harness()
    mkdirSync(path.join(h.root, 'notes'))
    writeFileSync(path.join(h.root, 'notes/en.md'), '## [1.0.0] - 2026-12-21\n- First *release*\n')
    h.loaded.config.notes = { dir: 'notes' }
    await releaseIos(h.context, h.loaded, h.credentials, 'done')
    const calls = h.requests.map((r) => `${r.method} ${r.url.split('?')[0]}`)
    expect(calls.slice(-4)).toEqual([
      `GET ${ASC}/v1/builds/B7/betaBuildLocalizations`,
      `POST ${ASC}/v1/betaBuildLocalizations`,
      `GET ${ASC}/v1/betaGroups`,
      `POST ${ASC}/v1/betaGroups/G/relationships/builds`,
    ])
    expect(JSON.parse(h.requests.at(-3)!.body as string).data.attributes).toEqual({
      locale: 'en-US',
      whatsNew: '• First release',
    })
  })

  it('refuses missing release notes before building', async () => {
    const h = harness()
    h.loaded.config.notes = { dir: 'notes' }
    await expect(releaseIos(h.context, h.loaded, h.credentials, 'done')).rejects.toThrow('has no en.md')
    expect(h.commands().some((command) => command.startsWith('xcodebuild'))).toBe(false)
    expect(h.requests).toEqual([])
  })

  it("refuses notes longer than TestFlight's 4000 characters before building", async () => {
    const h = harness()
    mkdirSync(path.join(h.root, 'notes'))
    writeFileSync(path.join(h.root, 'notes/en.md'), `## [1.0.0] - 2026-12-21\n- ${'a'.repeat(3999)}\n`)
    h.loaded.config.notes = { dir: 'notes' }
    await expect(releaseIos(h.context, h.loaded, h.credentials, 'done')).rejects.toThrow(
      'are 4001 characters, over the 4000 the store takes'
    )
    expect(h.commands().some((command) => command.startsWith('xcodebuild'))).toBe(false)
  })

  it('stops at a checked .ipa with --until build, asking App Store Connect only for the profile', async () => {
    const h = harness({ existing: true })
    const { artifact } = await releaseIos(h.context, h.loaded, h.credentials, 'build')
    expect(h.commands().some((command) => command.startsWith('xcrun'))).toBe(false)
    expect(h.requests.map((r) => r.url.split('?')[0])).toEqual([`${ASC}/v1/profiles`])
    expect(h.lines).toEqual([`ios: built and checked ${artifact}`])
  })

  it('stops after the upload with --until upload', async () => {
    const h = harness()
    const { artifact } = await releaseIos(h.context, h.loaded, h.credentials, 'upload')
    expect(path.basename(artifact)).toBe('App-1.0.0-7.ipa')
    expect(h.commands().at(-1)).toMatch(/^xcrun altool/)
    expect(h.requests.map((r) => r.url.split('?')[0])).toEqual([`${ASC}/v1/builds`, `${ASC}/v1/profiles`])
    expect(h.lines.at(-1)).toBe('ios: uploaded build 7')
  })

  it('keeps a profile Xcode already has', async () => {
    const h = harness()
    const [kept] = profileDirs(h.context.home)
    mkdirSync(kept, { recursive: true })
    writeFileSync(path.join(kept, 'UUID-1.mobileprovision'), 'mine')
    await releaseIos(h.context, h.loaded, h.credentials, 'build')
    await h.context.cleanUp()
    expect(readFileSync(path.join(kept, 'UUID-1.mobileprovision'), 'utf8')).toBe('mine')
  })

  it('removes the API key even when the upload fails', async () => {
    const h = harness()
    h.on('xcrun', ({ options }) => {
      h.seen.keysDir = options.env!.API_PRIVATE_KEYS_DIR
      throw new Error('upload failed')
    })
    await expect(releaseIos(h.context, h.loaded, h.credentials, 'done')).rejects.toThrow('upload failed')
    expect(existsSync(h.seen.keysDir as string)).toBe(false)
  })

  it('refuses to start off a Mac, with a different Node, or without the env', async () => {
    const h = harness()
    await expect(releaseIos({ ...h.context, platform: 'linux' }, h.loaded, h.credentials, 'done')).rejects.toThrow(
      new Error('release: iOS builds need a Mac')
    )
    writeFileSync(path.join(h.root, '.nvmrc'), '1')
    await expect(releaseIos(h.context, h.loaded, h.credentials, 'done')).rejects.toThrow('.nvmrc pins Node 1')
    const bare = harness()
    await expect(releaseIos({ ...bare.context, env: {} }, bare.loaded, bare.credentials, 'done')).rejects.toThrow(
      'the build needs EXPO_PUBLIC_API set'
    )
    expect(bare.calls).toEqual([])
    const noEnv = harness()
    noEnv.loaded.config.env = undefined
    await releaseIos(noEnv.context, noEnv.loaded, noEnv.credentials, 'build')
  })

  it('refuses a build number App Store Connect has, before building', async () => {
    const h = harness({ existing: true })
    await expect(releaseIos(h.context, h.loaded, h.credentials, 'done')).rejects.toThrow(
      new Error('release: App Store Connect has build 7 of 1.0.0 already - raise ios.buildNumber')
    )
    expect(h.commands().some((command) => command.startsWith('xcodebuild'))).toBe(false)
  })

  it('fails when prebuild made no workspace or project, or the export no .ipa', async () => {
    for (const made of [['App.xcodeproj'], ['App.xcworkspace']]) {
      const h = harness()
      h.on('npx expo prebuild', ({ options }) => {
        for (const name of made) mkdirSync(path.join(options.cwd!, 'ios', name), { recursive: true })
      })
      await expect(releaseIos(h.context, h.loaded, h.credentials, 'build')).rejects.toThrow(
        /^release: prebuild made no Xcode workspace in .*apps\/mobile\/ios$/
      )
    }
    const h = harness()
    h.on('xcodebuild -exportArchive', ({ args }) => {
      mkdirSync(args[args.indexOf('-exportPath') + 1], { recursive: true })
    })
    await expect(releaseIos(h.context, h.loaded, h.credentials, 'build')).rejects.toThrow(
      /^release: the export made no \.ipa in .*export$/
    )
  })

  it('fails a signature, an entitlement or a version the app config does not match', async () => {
    const development = harness({ apsEnvironment: 'development' })
    await expect(releaseIos(development.context, development.loaded, development.credentials, 'build')).rejects.toThrow(
      'aps-environment is development'
    )
    const stale = harness({ version: '1.0' })
    await expect(releaseIos(stale.context, stale.loaded, stale.credentials, 'build')).rejects.toThrow(
      new Error("release: the app's CFBundleShortVersionString is 1.0, but the app config says 1.0.0")
    )
    const build = harness()
    build.on('plutil -extract CFBundleVersion', () => ({ stdout: '6\n' }))
    await expect(releaseIos(build.context, build.loaded, build.credentials, 'build')).rejects.toThrow(
      'CFBundleVersion is 6, but the app config says 7'
    )
    const unsigned = harness()
    unsigned.on('codesign -dvv', () => ({ stderr: 'Authority=Apple Development: X\nTeamIdentifier=T1\n' }))
    await expect(releaseIos(unsigned.context, unsigned.loaded, unsigned.credentials, 'build')).rejects.toThrow(
      'not signed with Apple Distribution'
    )
  })
})
