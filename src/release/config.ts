import { readFile } from 'fs/promises'
import path from 'path'

import type { Context } from './context'

/** `release.config.json`: what a release needs besides secrets. Paths are relative to the file. */
export interface ReleaseConfig {
  /** The Expo app's folder. */
  app: string
  ios?: {
    teamId: string
    scheme: string
    /** The App Store provisioning profile's name, as App Store Connect lists it. */
    profileName: string
    /** The app's App Store Connect id (Apple ID), a number in a string. */
    appStoreId: string
    /** The TestFlight group a processed build joins. */
    testflightGroup: string
  }
  android?: {
    /** The Play track: `internal`, `alpha`, `beta` or `production`. */
    track: string
    /** The release's status on the track; `draft` for an app Play has not published yet. */
    releaseStatus?: 'completed' | 'draft'
    /** Every permission the bundle may ask for. Any other fails the release. */
    permissions: string[]
  }
  /** Release notes sent to the store: Play's release notes, TestFlight's What to Test. None without it. */
  notes?: {
    /** The folder of `<lang>.md` files (`en.md` required), relative to this file. */
    dir: string
    /** File language to store locale; `{ "en": "en-US" }` by default. */
    locales?: Record<string, string>
  }
  /** Env names the build needs (the app's EXPO_PUBLIC_* values): a release refuses to start without them. */
  env?: string[]
  credentials: {
    /** Names the secrets: Keychain items `<service>.<item>`, env `<SERVICE>_<ITEM>`. */
    service: string
  }
}

export type Platform = 'ios' | 'android'

/** A loaded config, with where it lives. */
export interface LoadedConfig {
  config: ReleaseConfig
  /** The config file's folder: the root copied for the build. */
  root: string
}

const isString = (value: unknown): value is string => typeof value === 'string' && value !== ''

const REQUIRED = {
  ios: ['teamId', 'scheme', 'profileName', 'appStoreId', 'testflightGroup'],
  android: ['track'],
} as const

/** Reads and checks `release.config.json` for `platform`, naming every problem at once. */
export async function loadReleaseConfig(file: string, platform: Platform): Promise<LoadedConfig> {
  const resolved = path.resolve(file)
  const config = JSON.parse(await readFile(resolved, 'utf8')) as ReleaseConfig
  const problems: string[] = []
  if (!isString(config.app)) problems.push('app')
  if (!isString(config.credentials?.service)) problems.push('credentials.service')
  const section = config[platform] as Record<string, unknown> | undefined
  for (const key of REQUIRED[platform]) if (!isString(section?.[key])) problems.push(`${platform}.${key}`)
  if (platform === 'android' && !Array.isArray(config.android?.permissions)) problems.push('android.permissions')
  if (config.notes !== undefined) {
    if (!isString(config.notes?.dir)) problems.push('notes.dir')
    const locales: unknown = config.notes?.locales
    if (
      locales !== undefined &&
      (typeof locales !== 'object' ||
        locales === null ||
        Array.isArray(locales) ||
        !Object.values(locales).every(isString))
    ) {
      problems.push('notes.locales')
    }
  }
  if (problems.length > 0) throw new Error(`release: ${file} is missing ${problems.join(', ')}`)
  return { config, root: path.dirname(resolved) }
}

/** The parts of the Expo config a release reads. */
export interface AppIdentity {
  /** The bundle id or package. */
  id: string
  version: string
  /** The iOS build number or Android versionCode, as a string. */
  build: string
  /** iOS only: `ios.infoPlist.ITSAppUsesNonExemptEncryption`. */
  encryption?: unknown
}

/** The app's id, version and build number for `platform`, from `expo config` in `appDir`. */
export async function appIdentity(
  context: Context,
  appDir: string,
  platform: Platform,
  env: NodeJS.ProcessEnv
): Promise<AppIdentity> {
  const { stdout } = await context.run('npx', ['expo', 'config', '--json', '--type', 'public'], {
    cwd: appDir,
    env,
    capture: true,
  })
  const expo = JSON.parse(stdout) as {
    version?: string
    ios?: { bundleIdentifier?: string; buildNumber?: string; infoPlist?: Record<string, unknown> }
    android?: { package?: string; versionCode?: number }
  }
  const read = {
    ios: () => ({
      identity: {
        id: expo.ios?.bundleIdentifier ?? '',
        version: expo.version ?? '',
        build: expo.ios?.buildNumber ?? '',
        encryption: expo.ios?.infoPlist?.ITSAppUsesNonExemptEncryption,
      },
      names: ['ios.bundleIdentifier', 'version', 'ios.buildNumber'],
    }),
    android: () => ({
      identity: {
        id: expo.android?.package ?? '',
        version: expo.version ?? '',
        build: expo.android?.versionCode === undefined ? '' : String(expo.android.versionCode),
      },
      names: ['android.package', 'version', 'android.versionCode'],
    }),
  }
  const { identity, names }: { identity: AppIdentity; names: string[] } = read[platform]()
  const missing = names.filter((_, index) => [identity.id, identity.version, identity.build][index] === '')
  if (missing.length > 0) throw new Error(`release: the app config sets no ${missing.join(', ')}`)
  if (platform === 'ios' && typeof identity.encryption !== 'boolean') {
    throw new Error(
      'release: the app config must declare ios.infoPlist.ITSAppUsesNonExemptEncryption - App Store Connect asks for ' +
        'it on every build, and only you can answer it'
    )
  }
  return identity
}
