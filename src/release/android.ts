import { copyFile, mkdtemp, readFile, readdir, rm, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import path from 'path'

import { type LoadedConfig, appIdentity } from './config'
import type { Context } from './context'
import { type Credentials, buildEnv } from './credentials'
import type { ReleaseResult, Until } from './ios'
import { releaseNotes } from './notes'
import { checkVersionCode, parseServiceAccount, playApi, playToken, publishBundle } from './play'
import { checkEnv, checkNode, prepare, scratchCopy } from './workspace'

/** The permissions a merged AndroidManifest.xml asks for. */
export function permissionsIn(manifest: string): string[] {
  return [...manifest.matchAll(/<uses-permission(?:-sdk-23)?\b[^>]*\bandroid:name="([^"]+)"/g)].map((match) => match[1])
}

/** Fails naming every permission the bundle asks for beyond `allowed`. */
export function checkPermissions(asked: string[], allowed: string[]): void {
  const extra = [...new Set(asked)].filter((name) => !allowed.includes(name)).sort()
  if (extra.length > 0) {
    throw new Error(
      `release: the bundle asks for ${extra.join(', ')}, which android.permissions does not allow - ` +
        'strip them in the app config (blockedPermissions), or allow them'
    )
  }
}

/** The permissions of the release build's merged manifests, which libraries add to. */
export async function releasePermissions(androidDir: string): Promise<string[]> {
  const intermediates = path.join(androidDir, 'app/build/intermediates')
  const manifests = (await readdir(intermediates, { recursive: true }))
    .map(String)
    .filter(
      (file) => /(^|\/)merged_manifests?\//.test(file) && /release/i.test(file) && file.endsWith('AndroidManifest.xml')
    )
  if (manifests.length === 0) throw new Error(`release: no merged release manifest under ${intermediates}`)
  const asked: string[] = []
  for (const file of manifests) asked.push(...permissionsIn(await readFile(path.join(intermediates, file), 'utf8')))
  return asked
}

/** The first SHA256 certificate fingerprint in keytool's output. */
export function fingerprint(keytool: string): string {
  const found = /SHA256: ([0-9A-F:]+)/.exec(keytool)?.[1]
  if (!found) throw new Error(`release: keytool printed no SHA256 fingerprint:\n${keytool.trim()}`)
  return found
}

/**
 * Builds the release bundle signed with the upload key and checks it, then - unless `until` stops it -
 * uploads it to Play and releases it on the configured track, in one edit.
 */
export async function releaseAndroid(
  context: Context,
  { config, root }: LoadedConfig,
  credentials: Credentials,
  until: Until
): Promise<ReleaseResult> {
  const android = config.android!
  await checkNode(root, process.version)
  checkEnv(context.env, config.env ?? [])
  const env = buildEnv(context.env, config.credentials.service)
  const keystore = Buffer.from(await credentials('android-upload-keystore'), 'base64')
  const password = await credentials('android-upload-password')
  const alias = await credentials('android-upload-alias')
  const account = until === 'build' ? null : parseServiceAccount(await credentials('play-service-account'))

  const work = await mkdtemp(path.join(tmpdir(), 'isikk-release-android-'))
  const scratch = path.join(work, 'src')
  context.defer(async () => await rm(scratch, { recursive: true, force: true }))
  await scratchCopy(context, root, scratch)
  await prepare(context, scratch, config.app, 'android', env)
  const appDir = path.join(scratch, config.app)
  const app = await appIdentity(context, appDir, 'android', env)
  const notes = await releaseNotes(root, config.notes, app.version, 'android')
  const versionCode = Number(app.build)
  const play = account && playApi(context, await playToken(context, account, Date.now()), app.id)
  if (play) await checkVersionCode(play, versionCode)

  const store = path.join(work, 'upload.p12')
  await writeFile(store, keystore, { mode: 0o600 })
  context.defer(async () => await rm(store))
  const androidDir = path.join(appDir, 'android')
  const signing = 'android.injected.signing'
  await context.run(
    './gradlew',
    ['bundleRelease', `-P${signing}.store.file=${store}`, `-P${signing}.key.alias=${alias}`],
    {
      cwd: androidDir,
      env: {
        ...env,
        [`ORG_GRADLE_PROJECT_${signing}.store.password`]: password,
        [`ORG_GRADLE_PROJECT_${signing}.key.password`]: password,
      },
    }
  )
  const built = path.join(androidDir, 'app/build/outputs/bundle/release/app-release.aab')
  const aab = path.join(work, `${app.id}-${app.version}-${app.build}.aab`)
  await copyFile(built, aab)

  const keytool = async (...args: string[]) =>
    (await context.run('keytool', args, { capture: true, env: { ...env, ISIKK_RELEASE_STOREPASS: password } })).stdout
  const signed = fingerprint(await keytool('-printcert', '-jarfile', aab))
  const upload = fingerprint(
    await keytool(
      '-list',
      '-v',
      '-keystore',
      store,
      '-storetype',
      'PKCS12',
      '-alias',
      alias,
      '-storepass:env',
      'ISIKK_RELEASE_STOREPASS'
    )
  )
  if (signed !== upload) throw new Error(`release: the bundle is signed by ${signed}, not the upload key ${upload}`)
  checkPermissions(await releasePermissions(androidDir), android.permissions)
  context.log(`android: built and checked ${aab}`)
  if (!play) return { artifact: aab }

  await publishBundle(
    play,
    await readFile(aab),
    versionCode,
    android.track,
    android.releaseStatus ?? 'completed',
    notes
  )
  context.log(`android: versionCode ${versionCode} of ${app.version} is on the ${android.track} track`)
  return { artifact: aab }
}
