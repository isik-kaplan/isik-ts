import type { Context } from './context'
import { jsonOf, signJwt } from './jwt'
import type { StoreNotes } from './notes'

/** A Google service account's key file, as kept in `play-service-account`. */
export interface ServiceAccount {
  client_email: string
  private_key: string
  token_uri?: string
}

export const PLAY = 'https://androidpublisher.googleapis.com'
const SCOPE = 'https://www.googleapis.com/auth/androidpublisher'
const TOKEN_URI = 'https://oauth2.googleapis.com/token'

/** Parses the `play-service-account` secret, naming what is missing. */
export function parseServiceAccount(json: string): ServiceAccount {
  const account = JSON.parse(json) as Partial<ServiceAccount>
  if (!account.client_email || !account.private_key) {
    throw new Error('release: play-service-account needs client_email and private_key')
  }
  return account as ServiceAccount
}

/** An access token for the Play Developer API, from the service account's signed assertion. */
export async function playToken(context: Context, account: ServiceAccount, now: number): Promise<string> {
  const iat = Math.floor(now / 1000)
  const audience = account.token_uri ?? TOKEN_URI
  const assertion = signJwt(
    'RS256',
    {},
    { iss: account.client_email, scope: SCOPE, aud: audience, iat, exp: iat + 3600 },
    account.private_key
  )
  const response = await context.fetch(audience, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }).toString(),
  })
  const json = jsonOf(await response.text()) as { access_token?: string; error_description?: string }
  if (!response.ok || !json.access_token) {
    throw new Error(`release: Google refused the service account: ${json.error_description ?? response.status}`)
  }
  context.secret(json.access_token)
  return json.access_token
}

/** The Play Developer API for one app, with one token. */
export function playApi(context: Context, token: string, packageName: string) {
  const base = `/androidpublisher/v3/applications/${packageName}/edits`
  const call = async (method: string, path: string, body?: BodyInit, type = 'application/json', upload = false) => {
    const response = await context.fetch(`${PLAY}${upload ? '/upload' : ''}${base}${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'content-type': type }) },
      body,
    })
    const text = await response.text()
    const json = jsonOf(text)
    if (!response.ok) {
      throw new Error(
        `release: Play ${method} ${base}${path} answered ${response.status}: ${json.error?.message ?? text}`
      )
    }
    return json
  }
  return {
    insert: async () => (await call('POST', '')).id as string,
    remove: async (edit: string) => {
      await call('DELETE', `/${edit}`)
    },
    bundles: async (edit: string) =>
      ((await call('GET', `/${edit}/bundles`)).bundles ?? []).map(
        (bundle: { versionCode: number }) => bundle.versionCode
      ) as number[],
    upload: async (edit: string, aab: Buffer) =>
      (await call('POST', `/${edit}/bundles?uploadType=media`, new Uint8Array(aab), 'application/octet-stream', true))
        .versionCode as number,
    track: async (edit: string, track: string, versionCode: number, status: string, notes: StoreNotes[] | null) => {
      const release = {
        versionCodes: [String(versionCode)],
        status,
        ...(notes ? { releaseNotes: notes.map(({ locale, text }) => ({ language: locale, text })) } : {}),
      }
      await call('PUT', `/${edit}/tracks/${track}`, JSON.stringify({ track, releases: [release] }))
    },
    commit: async (edit: string) => {
      await call('POST', `/${edit}:commit`)
    },
  }
}

export type PlayApi = ReturnType<typeof playApi>

/** Fails when Play has a bundle with `versionCode` already. Opens an edit to look, and deletes it. */
export async function checkVersionCode(play: PlayApi, versionCode: number): Promise<void> {
  const edit = await play.insert()
  try {
    if ((await play.bundles(edit)).includes(versionCode)) {
      throw new Error(`release: Play has versionCode ${versionCode} already - raise android.versionCode`)
    }
  } finally {
    await play.remove(edit)
  }
}

/** Uploads the bundle and releases it on `track`, in one edit; the edit is deleted if any step fails. */
export async function publishBundle(
  play: PlayApi,
  aab: Buffer,
  versionCode: number,
  track: string,
  status: string,
  notes: StoreNotes[] | null
): Promise<void> {
  const edit = await play.insert()
  try {
    const uploaded = await play.upload(edit, aab)
    if (uploaded !== versionCode) {
      throw new Error(`release: Play read versionCode ${uploaded} from the bundle, not ${versionCode}`)
    }
    await play.track(edit, track, versionCode, status, notes)
    await play.commit(edit)
  } catch (error) {
    await play.remove(edit).catch(() => undefined)
    throw error
  }
}
