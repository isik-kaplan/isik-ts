import { X509Certificate, createPrivateKey, randomBytes } from 'crypto'
import { existsSync } from 'fs'
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import path from 'path'

import { addToGroup, fetchProfile, findBuild, parseAscKey, setWhatsNew, waitForBuild } from './appstore'
import { type LoadedConfig, appIdentity } from './config'
import type { Context } from './context'
import { type Credentials, buildEnv } from './credentials'
import { releaseNotes } from './notes'
import { checkEnv, checkNode, prepare, scratchCopy } from './workspace'

const SIGNING_KEYS = [
  'CODE_SIGN_STYLE',
  'DEVELOPMENT_TEAM',
  'PROVISIONING_PROFILE_SPECIFIER',
  'CODE_SIGN_IDENTITY',
  '"CODE_SIGN_IDENTITY[sdk=iphoneos*]"',
]

/**
 * The app target's build configurations - those setting `PRODUCT_BUNDLE_IDENTIFIER` to the bundle id -
 * switched from Expo's automatic signing to manual signing with the distribution profile. Pods keep theirs.
 */
export function patchSigning(pbxproj: string, bundleId: string, teamId: string, profileName: string): string {
  let patched = false
  const result = pbxproj.replace(/buildSettings = \{\n([\s\S]*?)\n(\t*)\};/g, (block, body: string, indent: string) => {
    if (!new RegExp(`PRODUCT_BUNDLE_IDENTIFIER = "?${bundleId.replace(/\./g, '\\.')}"?;`).test(body)) return block
    patched = true
    const pad = `${indent}\t`
    const kept = body.split('\n').filter((line) => !SIGNING_KEYS.some((key) => line.trim().startsWith(`${key} =`)))
    const signing = [
      'CODE_SIGN_STYLE = Manual;',
      `DEVELOPMENT_TEAM = ${teamId};`,
      `PROVISIONING_PROFILE_SPECIFIER = "${profileName}";`,
      '"CODE_SIGN_IDENTITY[sdk=iphoneos*]" = "Apple Distribution";',
    ].map((line) => pad + line)
    return `buildSettings = {\n${[...kept, ...signing].join('\n')}\n${indent}};`
  })
  if (!patched) throw new Error(`release: no build configuration in the Xcode project builds ${bundleId}`)
  return result
}

/** ExportOptions.plist for an App Store Connect export, signed manually with the profile. */
export function exportOptions(bundleId: string, teamId: string, profileName: string): string {
  const escape = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>method</key><string>app-store-connect</string>
  <key>signingStyle</key><string>manual</string>
  <key>signingCertificate</key><string>Apple Distribution</string>
  <key>teamID</key><string>${escape(teamId)}</string>
  <key>provisioningProfiles</key>
  <dict><key>${escape(bundleId)}</key><string>${escape(profileName)}</string></dict>
  <key>uploadSymbols</key><true/>
  <key>manageAppVersionAndBuildNumber</key><false/>
</dict>
</plist>
`
}

/** Fails unless `codesign -dvv`'s output shows Apple Distribution for the team. */
export function checkSignature(codesign: string, teamId: string): void {
  if (!/^Authority=Apple Distribution: /m.test(codesign) || !codesign.includes(`TeamIdentifier=${teamId}\n`)) {
    throw new Error(`release: the app is not signed with Apple Distribution for team ${teamId}:\n${codesign.trim()}`)
  }
}

/** Fails when the app's push entitlement is not `production`, as App Store Connect wants it. */
export function checkEntitlements(entitlements: string): void {
  const aps = /<key>aps-environment<\/key>\s*<string>([^<]*)<\/string>/.exec(entitlements)?.[1]
  if (aps !== undefined && aps !== 'production') {
    throw new Error(`release: the app's aps-environment is ${aps}, not production`)
  }
}

/** Where Xcode keeps provisioning profiles: the old folder and Xcode 16's. */
export const profileDirs = (home: string) => [
  path.join(home, 'Library/MobileDevice/Provisioning Profiles'),
  path.join(home, 'Library/Developer/Xcode/UserData/Provisioning Profiles'),
]

/** Xcode's own Apple WWDR intermediates: the Mac's may be the expired one. */
export async function wwdrCertificates(context: Context): Promise<string[]> {
  const { stdout } = await context.run('xcode-select', ['-p'], { capture: true })
  // Developer's parent, so the trailing newline of the path printed goes with its last part.
  const dir = path.join(stdout, '../SharedFrameworks/DVTFoundation.framework/Versions/A/Resources')
  const found = (await readdir(dir).catch(() => [] as string[])).filter((name) => /^AppleWWDRCA.*\.cer$/.test(name))
  if (found.length === 0) throw new Error(`release: Xcode ships no Apple WWDR certificate in ${dir}`)
  return found.map((name) => path.join(dir, name))
}

/**
 * A keychain of its own holding the distribution key and certificate and the WWDR intermediates, put
 * first in the search list, with the profile copied where Xcode looks. Everything is undone by cleanup.
 */
export async function signingKeychain(
  context: Context,
  work: string,
  key: string,
  cert: string,
  profile: { uuid: string; content: Buffer }
): Promise<string> {
  const keychain = path.join(work, 'release.keychain-db')
  const password = randomBytes(24).toString('hex')
  context.secret(password)
  const security = async (...args: string[]) => await context.run('security', args, { capture: true })
  const { stdout } = await security('list-keychains', '-d', 'user')
  const original = [...stdout.matchAll(/"([^"]+)"/g)].map((match) => match[1])
  await security('create-keychain', '-p', password, keychain)
  context.defer(async () => await security('delete-keychain', keychain))
  await security('set-keychain-settings', '-lut', '21600', keychain)
  await security('unlock-keychain', '-p', password, keychain)
  const keyFile = path.join(work, 'dist-key.pem')
  await writeFile(keyFile, createPrivateKey(key).export({ type: 'pkcs1', format: 'pem' }), { mode: 0o600 })
  await security('import', keyFile, '-k', keychain, '-f', 'openssl', '-t', 'priv', '-T', '/usr/bin/codesign')
  await rm(keyFile)
  const certFile = path.join(work, 'dist-cert.cer')
  await writeFile(certFile, new X509Certificate(cert).raw)
  await security('import', certFile, '-k', keychain, '-t', 'cert', '-T', '/usr/bin/codesign')
  for (const wwdr of await wwdrCertificates(context)) await security('import', wwdr, '-k', keychain, '-t', 'cert')
  await security('set-key-partition-list', '-S', 'apple-tool:,apple:,codesign:', '-s', '-k', password, keychain)
  await security('list-keychains', '-d', 'user', '-s', keychain, ...original)
  context.defer(async () => await security('list-keychains', '-d', 'user', '-s', ...original))
  for (const dir of profileDirs(context.home)) {
    const file = path.join(dir, `${profile.uuid}.mobileprovision`)
    if (existsSync(file)) continue
    await mkdir(dir, { recursive: true })
    await writeFile(file, profile.content)
    context.defer(async () => await rm(file))
  }
  return keychain
}

export type Until = 'build' | 'upload' | 'done'

/** What a release made: the .ipa or .aab, kept where it says. */
export interface ReleaseResult {
  artifact: string
}

/**
 * Builds, signs and checks the iOS app, then - unless `until` stops it - uploads it to App Store Connect,
 * waits for processing and puts it in the TestFlight group. Cleans up after itself through the context.
 */
export async function releaseIos(
  context: Context,
  { config, root }: LoadedConfig,
  credentials: Credentials,
  until: Until
): Promise<ReleaseResult> {
  const ios = config.ios!
  if (context.platform !== 'darwin') throw new Error('release: iOS builds need a Mac')
  await checkNode(root, process.version)
  checkEnv(context.env, config.env ?? [])
  const env = buildEnv(context.env, config.credentials.service)
  const ascKey = parseAscKey(await credentials('asc-api-key'))
  const distKey = await credentials('ios-dist-key')
  const distCert = await credentials('ios-dist-cert')

  const work = await mkdtemp(path.join(tmpdir(), 'isikk-release-ios-'))
  const scratch = path.join(work, 'src')
  context.defer(async () => await rm(scratch, { recursive: true }))
  await scratchCopy(context, root, scratch)
  await prepare(context, scratch, config.app, 'ios', env)
  const appDir = path.join(scratch, config.app)
  const app = await appIdentity(context, appDir, 'ios', env)
  const notes = await releaseNotes(root, config.notes, app.version, 'ios')
  if (until !== 'build' && (await findBuild(context, ascKey, ios.appStoreId, app.version, app.build))) {
    throw new Error(
      `release: App Store Connect has build ${app.build} of ${app.version} already - raise ios.buildNumber`
    )
  }
  const profile = await fetchProfile(context, ascKey, ios.profileName)

  const native = path.join(appDir, 'ios')
  const entries = await readdir(native)
  const workspace = entries.find((name) => name.endsWith('.xcworkspace'))
  const project = entries.find((name) => name.endsWith('.xcodeproj'))
  if (!workspace || !project) throw new Error(`release: prebuild made no Xcode workspace in ${native}`)
  const pbxFile = path.join(native, project, 'project.pbxproj')
  await writeFile(pbxFile, patchSigning(await readFile(pbxFile, 'utf8'), app.id, ios.teamId, ios.profileName))

  const keychain = await signingKeychain(context, work, distKey, distCert, profile)
  const archive = path.join(work, `${ios.scheme}.xcarchive`)
  await context.run(
    'xcodebuild',
    [
      '-workspace',
      path.join(native, workspace),
      '-scheme',
      ios.scheme,
      '-configuration',
      'Release',
      '-destination',
      'generic/platform=iOS',
      '-archivePath',
      archive,
      'archive',
      `OTHER_CODE_SIGN_FLAGS=--keychain ${keychain}`,
    ],
    { cwd: native, env }
  )
  const options = path.join(work, 'ExportOptions.plist')
  await writeFile(options, exportOptions(app.id, ios.teamId, ios.profileName))
  const exported = path.join(work, 'export')
  await context.run(
    'xcodebuild',
    ['-exportArchive', '-archivePath', archive, '-exportPath', exported, '-exportOptionsPlist', options],
    { cwd: native, env }
  )
  const ipaName = (await readdir(exported)).find((name) => name.endsWith('.ipa'))
  if (!ipaName) throw new Error(`release: the export made no .ipa in ${exported}`)
  const ipa = path.join(work, `${ios.scheme}-${app.version}-${app.build}.ipa`)
  await copyFile(path.join(exported, ipaName), ipa)

  const unpacked = path.join(work, 'ipa')
  await context.run('unzip', ['-q', ipa, '-d', unpacked])
  const bundle = (await readdir(path.join(unpacked, 'Payload'))).find((name) => name.endsWith('.app'))!
  const appPath = path.join(unpacked, 'Payload', bundle)
  checkSignature((await context.run('codesign', ['-dvv', appPath], { capture: true })).stderr, ios.teamId)
  checkEntitlements(
    (await context.run('codesign', ['-d', '--entitlements', '-', '--xml', appPath], { capture: true })).stdout
  )
  const plist = path.join(appPath, 'Info.plist')
  for (const [field, wanted] of [
    ['CFBundleShortVersionString', app.version],
    ['CFBundleVersion', app.build],
  ]) {
    const actual = (
      await context.run('plutil', ['-extract', field, 'raw', '-o', '-', plist], { capture: true })
    ).stdout.trim()
    if (actual !== wanted)
      throw new Error(`release: the app's ${field} is ${actual}, but the app config says ${wanted}`)
  }
  context.log(`ios: built and checked ${ipa}`)
  if (until === 'build') return { artifact: ipa }

  const keys = path.join(work, 'private_keys')
  await mkdir(keys, { mode: 0o700 })
  const p8 = path.join(keys, `AuthKey_${ascKey.key_id}.p8`)
  await writeFile(p8, ascKey.private_key, { mode: 0o600 })
  try {
    await context.run(
      'xcrun',
      ['altool', '--upload-app', '-f', ipa, '-t', 'ios', '--apiKey', ascKey.key_id, '--apiIssuer', ascKey.issuer_id],
      { env: { ...env, API_PRIVATE_KEYS_DIR: keys } }
    )
  } finally {
    await rm(keys, { recursive: true })
  }
  context.log(`ios: uploaded build ${app.build}`)
  if (until === 'upload') return { artifact: ipa }

  const buildId = await waitForBuild(context, ascKey, ios.appStoreId, app.version, app.build)
  if (notes) await setWhatsNew(context, ascKey, buildId, notes)
  await addToGroup(context, ascKey, ios.appStoreId, ios.testflightGroup, buildId)
  context.log(`ios: build ${app.build} of ${app.version} is on TestFlight in ${ios.testflightGroup}`)
  return { artifact: ipa }
}
