import path from 'path'

import { releaseAndroid } from './android'
import { type Platform, appIdentity, loadReleaseConfig } from './config'
import type { Context } from './context'
import { CREDENTIAL_ITEMS, type Credentials, buildEnv, envCredentials, keychainCredentials } from './credentials'
import { type Until, releaseIos } from './ios'
import { releaseNotes } from './notes'
import { checkEnv, checkNode } from './workspace'

export const USAGE = `Usage: isikk-release <ios|android> [options]

  --config <file>           release.config.json (default: ./release.config.json)
  --credentials <source>    keychain (macOS) or env (default: keychain on a Mac, env elsewhere)
  --until <step>            build: a checked .ipa or .aab, nothing leaves the machine
                            upload: stop once uploaded (iOS; Android releases in one step)
                            done: through to TestFlight or the Play track (default)
  --dry-run                 check the config, the app config, Node, the env, the tools and that every
                            credential exists, and print the plan; builds nothing, calls no API
`

const TOOLS: Record<Platform, string[]> = {
  ios: ['git', 'npm', 'npx', 'xcodebuild', 'xcrun', 'xcode-select', 'security', 'codesign', 'plutil', 'unzip'],
  android: ['git', 'npm', 'npx', 'java', 'keytool'],
}

interface Options {
  platform: Platform
  config: string
  credentials: 'keychain' | 'env'
  until: Until
  dryRun: boolean
}

function parse(argv: string[], context: Context): Options | string {
  const options: Partial<Options> = {
    config: 'release.config.json',
    credentials: context.platform === 'darwin' ? 'keychain' : 'env',
    until: 'done',
    dryRun: false,
  }
  // Each option's setter: the problem with a value it refuses, else undefined.
  const values: Record<string, (value: string) => string | undefined> = {
    '--config': (value) => {
      options.config = value
      return undefined
    },
    '--credentials': (value) => {
      if (value !== 'keychain' && value !== 'env') return '--credentials takes keychain or env'
      options.credentials = value
      return undefined
    },
    '--until': (value) => {
      if (value !== 'build' && value !== 'upload' && value !== 'done') return '--until takes build, upload or done'
      options.until = value
      return undefined
    },
  }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--dry-run') options.dryRun = true
    else if (arg === 'ios' || arg === 'android') {
      if (options.platform) return 'name one platform'
      options.platform = arg
    } else if (arg in values) {
      if (argv[i + 1] === undefined) return `${arg} needs a value`
      const problem = values[arg](argv[(i += 1)])
      if (problem) return problem
    } else return `unknown argument ${arg}`
  }
  return options.platform ? (options as Options) : 'name a platform: ios or android'
}

async function dryRun(context: Context, options: Options, credentials: Credentials): Promise<void> {
  const loaded = await loadReleaseConfig(options.config, options.platform)
  const { config, root } = loaded
  await checkNode(root, process.version)
  checkEnv(context.env, config.env ?? [])
  const missing: string[] = []
  for (const tool of TOOLS[options.platform]) {
    await context.run('which', [tool], { capture: true }).catch(() => missing.push(tool))
  }
  if (missing.length > 0) throw new Error(`release: this machine has no ${missing.join(', ')}`)
  const needed = CREDENTIAL_ITEMS[options.platform].filter(
    (item) => !(options.until === 'build' && item === 'play-service-account')
  )
  for (const item of needed) await credentials(item)
  const app = await appIdentity(
    context,
    path.join(root, config.app),
    options.platform,
    buildEnv(context.env, config.credentials.service)
  )
  const notes = await releaseNotes(root, config.notes, app.version, options.platform)
  const languages = notes ? ` with release notes in ${notes.map((note) => note.locale).join(', ')}` : ''
  const steps =
    options.platform === 'ios'
      ? [
          'copy the project, npm ci, expo prebuild --platform ios --clean',
          options.until === 'build' ? null : `check App Store Connect has no build ${app.build} of ${app.version}`,
          `sign manually with the profile ${config.ios!.profileName} for team ${config.ios!.teamId}, in a keychain of its own`,
          `archive and export the ${config.ios!.scheme} scheme, then check its signature, entitlements and version`,
          options.until === 'build' ? null : 'upload with altool',
          options.until === 'done'
            ? `wait for processing, then${notes ? ` set What to Test in ${notes.map((note) => note.locale).join(', ')} and` : ''} add it to TestFlight's ${config.ios!.testflightGroup}`
            : null,
        ]
      : [
          options.until === 'build' ? null : `check Play has no versionCode ${app.build}`,
          'copy the project, npm ci, expo prebuild --platform android --clean',
          'gradlew bundleRelease, signed with the upload key, then check its signer and permissions',
          options.until === 'build'
            ? null
            : `upload it and release it on the ${config.android!.track} track${languages}`,
        ]
  context.log(
    `dry run: ${options.platform} ${app.id} ${app.version} (${app.build}), credentials from ${options.credentials}`
  )
  steps.filter(Boolean).forEach((step, index) => context.log(`  ${index + 1}. ${step}`))
}

/** Runs the command; resolves its exit code. Cleans up on every way out. */
export async function main(argv: string[], context: Context): Promise<number> {
  if (argv.includes('-h') || argv.includes('--help')) {
    context.log(USAGE)
    return 0
  }
  const options = parse(argv, context)
  if (typeof options === 'string') {
    context.log(`isikk-release: ${options}\n\n${USAGE}`)
    return 2
  }
  try {
    const { config } = await loadReleaseConfig(options.config, options.platform)
    const credentials = (options.credentials === 'keychain' ? keychainCredentials : envCredentials)(
      context,
      config.credentials.service
    )
    if (options.dryRun) {
      await dryRun(context, options, credentials)
      return 0
    }
    const release = options.platform === 'ios' ? releaseIos : releaseAndroid
    const { artifact } = await release(
      context,
      await loadReleaseConfig(options.config, options.platform),
      credentials,
      options.until
    )
    context.log(`isikk-release: done - ${artifact}`)
    return 0
  } catch (error) {
    context.log(error instanceof Error ? error.message : String(error))
    return 1
  } finally {
    await context.cleanUp()
  }
}
