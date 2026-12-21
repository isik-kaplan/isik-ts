import type { Context } from './context'
import { jsonOf, signJwt } from './jwt'
import type { StoreNotes } from './notes'

/** The team API key, as kept: `{ issuer_id, key_id, private_key }`. */
export interface AscKey {
  issuer_id: string
  key_id: string
  private_key: string
}

export const ASC = 'https://api.appstoreconnect.apple.com'

/** Parses the `asc-api-key` secret, naming what is missing. */
export function parseAscKey(json: string): AscKey {
  const key = JSON.parse(json) as Partial<AscKey>
  if (!key.issuer_id || !key.key_id || !key.private_key) {
    throw new Error('release: asc-api-key needs issuer_id, key_id and private_key')
  }
  return key as AscKey
}

/** A 20-minute App Store Connect token, the longest Apple takes. */
export function ascToken(key: AscKey, now: number): string {
  const iat = Math.floor(now / 1000)
  return signJwt(
    'ES256',
    { kid: key.key_id },
    { iss: key.issuer_id, iat, exp: iat + 20 * 60, aud: 'appstoreconnect-v1' },
    key.private_key
  )
}

type Json = Record<string, any>

/** One App Store Connect call, signed afresh; rejects with Apple's first error on a non-2xx. */
export async function asc(context: Context, key: AscKey, method: string, path: string, body?: unknown): Promise<Json> {
  const response = await context.fetch(`${ASC}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${ascToken(key, Date.now())}`,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    body: JSON.stringify(body),
  })
  const json = jsonOf(await response.text())
  if (!response.ok) {
    const error = json.errors?.[0]
    throw new Error(
      `release: App Store Connect ${method} ${path} answered ${response.status}${error ? `: ${error.detail ?? error.title}` : ''}`
    )
  }
  return json
}

const buildsPath = (appStoreId: string, version: string, build: string) =>
  `/v1/builds?filter[app]=${appStoreId}&filter[version]=${encodeURIComponent(build)}` +
  `&filter[preReleaseVersion.version]=${encodeURIComponent(version)}&limit=1`

/** The build of `version` numbered `build`, or null when App Store Connect has none. */
export async function findBuild(
  context: Context,
  key: AscKey,
  appStoreId: string,
  version: string,
  build: string
): Promise<Json | null> {
  return (await asc(context, key, 'GET', buildsPath(appStoreId, version, build))).data?.[0] ?? null
}

/** The active App Store profile named `name`: its uuid and its content. */
export async function fetchProfile(
  context: Context,
  key: AscKey,
  name: string
): Promise<{ uuid: string; content: Buffer }> {
  const query = `/v1/profiles?filter[name]=${encodeURIComponent(name)}&filter[profileType]=IOS_APP_STORE&limit=1`
  const profile = (await asc(context, key, 'GET', query)).data?.[0]
  if (!profile) throw new Error(`release: App Store Connect has no App Store profile named ${name}`)
  if (profile.attributes.profileState !== 'ACTIVE') {
    throw new Error(`release: the profile ${name} is ${profile.attributes.profileState}, not ACTIVE - renew it`)
  }
  return { uuid: profile.attributes.uuid, content: Buffer.from(profile.attributes.profileContent, 'base64') }
}

/** Waits for the uploaded build to finish processing; resolves its id. */
export async function waitForBuild(
  context: Context,
  key: AscKey,
  appStoreId: string,
  version: string,
  build: string,
  { interval = 30_000, attempts = 120 } = {}
): Promise<string> {
  for (let attempt = 1; ; attempt += 1) {
    const found = await findBuild(context, key, appStoreId, version, build)
    const state: string | undefined = found?.attributes.processingState
    if (state === 'VALID') return found!.id as string
    if (state === 'FAILED' || state === 'INVALID') {
      throw new Error(`release: App Store Connect processed build ${build} as ${state}`)
    }
    if (attempt >= attempts) throw new Error(`release: build ${build} was still not processed after ${attempts} checks`)
    context.log(`ios: build ${build} is ${state ?? 'not listed yet'}, checking again`)
    await context.sleep(interval)
  }
}

/** Puts the build in the TestFlight group; an internal group that sees every build needs nothing. */
export async function addToGroup(
  context: Context,
  key: AscKey,
  appStoreId: string,
  group: string,
  buildId: string
): Promise<void> {
  const query = `/v1/betaGroups?filter[app]=${appStoreId}&filter[name]=${encodeURIComponent(group)}&limit=1`
  const found = (await asc(context, key, 'GET', query)).data?.[0]
  if (!found) throw new Error(`release: the app has no TestFlight group named ${group}`)
  if (found.attributes.isInternalGroup && found.attributes.hasAccessToAllBuilds) {
    context.log(`ios: ${group} sees every build already`)
    return
  }
  await asc(context, key, 'POST', `/v1/betaGroups/${found.id}/relationships/builds`, {
    data: [{ type: 'builds', id: buildId }],
  })
}

/** Sets the processed build's TestFlight What to Test, one localization per locale. */
export async function setWhatsNew(context: Context, key: AscKey, buildId: string, notes: StoreNotes[]): Promise<void> {
  const existing = new Map<string, string>()
  for (const item of (await asc(context, key, 'GET', `/v1/builds/${buildId}/betaBuildLocalizations?limit=50`)).data ??
    []) {
    existing.set(item.attributes.locale, item.id)
  }
  for (const { locale, text } of notes) {
    const id = existing.get(locale)
    if (id === undefined) {
      await asc(context, key, 'POST', '/v1/betaBuildLocalizations', {
        data: {
          type: 'betaBuildLocalizations',
          attributes: { locale, whatsNew: text },
          relationships: { build: { data: { type: 'builds', id: buildId } } },
        },
      })
    } else {
      await asc(context, key, 'PATCH', `/v1/betaBuildLocalizations/${id}`, {
        data: { type: 'betaBuildLocalizations', id, attributes: { whatsNew: text } },
      })
    }
  }
}
