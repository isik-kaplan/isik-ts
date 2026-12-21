// @vitest-environment node
import { generateKeyPairSync } from 'crypto'
import { describe, expect, it, vi } from 'vitest'

import {
  ASC,
  addToGroup,
  asc,
  ascToken,
  fetchProfile,
  findBuild,
  parseAscKey,
  setWhatsNew,
  waitForBuild,
} from '../../src/release/appstore'
import { PLAY, checkVersionCode, parseServiceAccount, playApi, playToken, publishBundle } from '../../src/release/play'
import { ecKey, fake } from './support'

const decode = (part: string) => JSON.parse(Buffer.from(part, 'base64url').toString()) as Record<string, unknown>
const KEY = { issuer_id: 'ISS', key_id: 'KID', private_key: ecKey() }

describe('App Store Connect', () => {
  it('parses the key, naming what it lacks', () => {
    expect(parseAscKey(JSON.stringify(KEY))).toEqual(KEY)
    for (const missing of ['issuer_id', 'key_id', 'private_key']) {
      expect(() => parseAscKey(JSON.stringify({ ...KEY, [missing]: '' }))).toThrow(
        new Error('release: asc-api-key needs issuer_id, key_id and private_key')
      )
    }
  })

  it('makes a 20-minute token for App Store Connect', () => {
    const [header, payload] = ascToken(KEY, 1_700_000_000_999).split('.')
    expect(decode(header)).toEqual({ alg: 'ES256', typ: 'JWT', kid: 'KID' })
    expect(decode(payload)).toEqual({ iss: 'ISS', iat: 1_700_000_000, exp: 1_700_001_200, aud: 'appstoreconnect-v1' })
  })

  it('calls with a fresh bearer token, sending JSON only with a body', async () => {
    const { context, route, requests } = fake()
    route('GET', () => ({ json: { data: [] } }))
    route('POST', () => ({ text: '' }))
    expect(await asc(context, KEY, 'GET', '/v1/x')).toEqual({ data: [] })
    expect(await asc(context, KEY, 'POST', '/v1/y', { a: 1 })).toEqual({})
    expect(requests[0].url).toBe(`${ASC}/v1/x`)
    expect(Object.keys(requests[0].headers)).toEqual(['authorization'])
    expect(requests[0].headers.authorization).toMatch(/^Bearer [\w-]+\.[\w-]+\.[\w-]+$/)
    expect(requests[0].body).toBeUndefined()
    expect(requests[1].headers['content-type']).toBe('application/json')
    expect(requests[1].body).toBe('{"a":1}')
  })

  it("rejects with Apple's first error, its detail else its title", async () => {
    const { context, route } = fake()
    route('GET https://api.appstoreconnect.apple.com/v1/a', () => ({
      status: 409,
      json: { errors: [{ title: 'T', detail: 'D' }, { detail: 'no' }] },
    }))
    route('GET https://api.appstoreconnect.apple.com/v1/b', () => ({ status: 403, json: { errors: [{ title: 'T' }] } }))
    route('GET https://api.appstoreconnect.apple.com/v1/c', () => ({ status: 500, text: '' }))
    await expect(asc(context, KEY, 'GET', '/v1/a')).rejects.toThrow(
      new Error('release: App Store Connect GET /v1/a answered 409: D')
    )
    await expect(asc(context, KEY, 'GET', '/v1/b')).rejects.toThrow(/answered 403: T$/)
    await expect(asc(context, KEY, 'GET', '/v1/c')).rejects.toThrow(/answered 500$/)
  })

  it('finds a build by app, version and build number', async () => {
    const { context, route, requests } = fake()
    route('GET', () => ({ json: { data: [{ id: 'B' }] } }))
    expect(await findBuild(context, KEY, '9', '1.0 b', '7/')).toEqual({ id: 'B' })
    expect(requests[0].url).toBe(
      `${ASC}/v1/builds?filter[app]=9&filter[version]=7%2F&filter[preReleaseVersion.version]=1.0%20b&limit=1`
    )
    const empty = fake()
    empty.route('GET', () => ({ json: { data: [] } }))
    expect(await findBuild(empty.context, KEY, '9', '1', '1')).toBeNull()
    const bare = fake()
    bare.route('GET', () => ({ json: {} }))
    expect(await findBuild(bare.context, KEY, '9', '1', '1')).toBeNull()
  })

  it('fetches an active profile by name', async () => {
    const { context, route, requests } = fake()
    route('GET', () => ({
      json: { data: [{ attributes: { profileState: 'ACTIVE', uuid: 'U', profileContent: 'aGk=' } }] },
    }))
    expect(await fetchProfile(context, KEY, 'My Profile')).toEqual({ uuid: 'U', content: Buffer.from('hi') })
    expect(requests[0].url).toBe(
      `${ASC}/v1/profiles?filter[name]=My%20Profile&filter[profileType]=IOS_APP_STORE&limit=1`
    )
  })

  it('refuses a missing or inactive profile', async () => {
    const none = fake()
    none.route('GET', () => ({ json: { data: [] } }))
    await expect(fetchProfile(none.context, KEY, 'P')).rejects.toThrow(
      new Error('release: App Store Connect has no App Store profile named P')
    )
    const bare = fake()
    bare.route('GET', () => ({ json: {} }))
    await expect(fetchProfile(bare.context, KEY, 'P')).rejects.toThrow('no App Store profile named P')
    const expired = fake()
    expired.route('GET', () => ({ json: { data: [{ attributes: { profileState: 'INVALID' } }] } }))
    await expect(fetchProfile(expired.context, KEY, 'P')).rejects.toThrow(
      new Error('release: the profile P is INVALID, not ACTIVE - renew it')
    )
  })

  it('waits for processing, sleeping between checks', async () => {
    const { context, route, lines } = fake()
    const states = [undefined, 'PROCESSING', 'VALID']
    route('GET', () => {
      const state = states.shift()
      return { json: { data: state === undefined ? [] : [{ id: 'B', attributes: { processingState: state } }] } }
    })
    expect(await waitForBuild(context, KEY, '9', '1', '7', { interval: 5 })).toBe('B')
    expect(context.sleep).toHaveBeenCalledTimes(2)
    expect(context.sleep).toHaveBeenCalledWith(5)
    expect(lines).toEqual([
      'ios: build 7 is not listed yet, checking again',
      'ios: build 7 is PROCESSING, checking again',
    ])
  })

  it('waits 30 seconds by default, and gives up after the attempts', async () => {
    const { context, route } = fake()
    route('GET', () => ({ json: { data: [{ id: 'B', attributes: { processingState: 'PROCESSING' } }] } }))
    await expect(waitForBuild(context, KEY, '9', '1', '7', { attempts: 2 })).rejects.toThrow(
      new Error('release: build 7 was still not processed after 2 checks')
    )
    expect(context.sleep).toHaveBeenCalledTimes(1)
    expect(context.sleep).toHaveBeenCalledWith(30_000)
    const many = fake()
    let checks = 0
    many.route('GET', () => {
      checks += 1
      return { json: { data: [] } }
    })
    await expect(waitForBuild(many.context, KEY, '9', '1', '7')).rejects.toThrow('after 120 checks')
    expect(checks).toBe(120)
  })

  it('fails on a build Apple refused', async () => {
    for (const state of ['FAILED', 'INVALID']) {
      const { context, route } = fake()
      route('GET', () => ({ json: { data: [{ id: 'B', attributes: { processingState: state } }] } }))
      await expect(waitForBuild(context, KEY, '9', '1', '7')).rejects.toThrow(
        new Error(`release: App Store Connect processed build 7 as ${state}`)
      )
    }
  })

  it('adds the build to a group that does not see every build', async () => {
    for (const attributes of [
      { isInternalGroup: false, hasAccessToAllBuilds: true },
      { isInternalGroup: true, hasAccessToAllBuilds: false },
    ]) {
      const { context, route, requests } = fake()
      route('GET', () => ({ json: { data: [{ id: 'G', attributes }] } }))
      route('POST', () => ({ status: 204 }))
      await addToGroup(context, KEY, '9', 'QA team', 'B')
      expect(requests[0].url).toBe(`${ASC}/v1/betaGroups?filter[app]=9&filter[name]=QA%20team&limit=1`)
      expect(requests[1]).toMatchObject({
        method: 'POST',
        url: `${ASC}/v1/betaGroups/G/relationships/builds`,
        body: JSON.stringify({ data: [{ type: 'builds', id: 'B' }] }),
      })
    }
  })

  it('leaves an internal group that sees every build, and names a missing group', async () => {
    const { context, route, requests, lines } = fake()
    route('GET', () => ({
      json: { data: [{ id: 'G', attributes: { isInternalGroup: true, hasAccessToAllBuilds: true } }] },
    }))
    await addToGroup(context, KEY, '9', 'Internal', 'B')
    expect(requests).toHaveLength(1)
    expect(lines).toEqual(['ios: Internal sees every build already'])
    const none = fake()
    none.route('GET', () => ({ json: { data: [] } }))
    await expect(addToGroup(none.context, KEY, '9', 'Internal', 'B')).rejects.toThrow(
      new Error('release: the app has no TestFlight group named Internal')
    )
    const bare = fake()
    bare.route('GET', () => ({ json: {} }))
    await expect(addToGroup(bare.context, KEY, '9', 'Internal', 'B')).rejects.toThrow('no TestFlight group')
  })
})

describe('setWhatsNew', () => {
  it("updates the build's existing localizations and creates the rest", async () => {
    const { context, route, requests } = fake()
    route(`GET ${ASC}/v1/builds/B/betaBuildLocalizations`, () => ({
      json: {
        data: [
          { id: 'L1', attributes: { locale: 'en-US' } },
          { id: 'L2', attributes: { locale: 'fr-FR' } },
        ],
      },
    }))
    route('PATCH', () => ({ json: {} }))
    route('POST', () => ({ json: {} }))
    await setWhatsNew(context, KEY, 'B', [
      { locale: 'en-US', file: 'en.md', text: '• One' },
      { locale: 'de-DE', file: 'de.md', text: '• Eins' },
    ])
    expect(requests.map((request) => `${request.method} ${request.url}`)).toEqual([
      `GET ${ASC}/v1/builds/B/betaBuildLocalizations?limit=50`,
      `PATCH ${ASC}/v1/betaBuildLocalizations/L1`,
      `POST ${ASC}/v1/betaBuildLocalizations`,
    ])
    expect(JSON.parse(requests[1].body as string)).toEqual({
      data: { type: 'betaBuildLocalizations', id: 'L1', attributes: { whatsNew: '• One' } },
    })
    expect(JSON.parse(requests[2].body as string)).toEqual({
      data: {
        type: 'betaBuildLocalizations',
        attributes: { locale: 'de-DE', whatsNew: '• Eins' },
        relationships: { build: { data: { type: 'builds', id: 'B' } } },
      },
    })
  })

  it('creates every localization for a build without any', async () => {
    const { context, route, requests } = fake()
    route('GET', () => ({ json: {} }))
    route('POST', () => ({ json: {} }))
    await setWhatsNew(context, KEY, 'B', [{ locale: 'en-US', file: 'en.md', text: '• One' }])
    expect(requests.map((request) => request.method)).toEqual(['GET', 'POST'])
  })
})

describe('Play', () => {
  const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 })
    .privateKey.export({ type: 'pkcs8', format: 'pem' })
    .toString()
  const ACCOUNT = { client_email: 'svc@x.iam', private_key: rsa }

  it('parses the service account, naming what it lacks', () => {
    expect(parseServiceAccount(JSON.stringify(ACCOUNT))).toEqual(ACCOUNT)
    for (const missing of ['client_email', 'private_key']) {
      expect(() => parseServiceAccount(JSON.stringify({ ...ACCOUNT, [missing]: '' }))).toThrow(
        new Error('release: play-service-account needs client_email and private_key')
      )
    }
  })

  it('trades a signed assertion for a token, at the account token_uri or Google default', async () => {
    for (const [account, uri] of [
      [ACCOUNT, 'https://oauth2.googleapis.com/token'],
      [{ ...ACCOUNT, token_uri: 'https://tokens.test/t' }, 'https://tokens.test/t'],
    ] as const) {
      const { context, route, requests, lines } = fake()
      route(`POST ${uri}`, () => ({ json: { access_token: 'AT' } }))
      expect(await playToken(context, account, 1_700_000_000_500)).toBe('AT')
      expect(requests[0].headers).toEqual({ 'content-type': 'application/x-www-form-urlencoded' })
      const form = new URLSearchParams(requests[0].body as string)
      expect(form.get('grant_type')).toBe('urn:ietf:params:oauth:grant-type:jwt-bearer')
      const [header, payload] = form.get('assertion')!.split('.')
      expect(decode(header)).toEqual({ alg: 'RS256', typ: 'JWT' })
      expect(decode(payload)).toEqual({
        iss: 'svc@x.iam',
        scope: 'https://www.googleapis.com/auth/androidpublisher',
        aud: uri,
        iat: 1_700_000_000,
        exp: 1_700_003_600,
      })
      context.log('AT')
      expect(lines).toEqual(['***'])
    }
  })

  it('names why Google refused the account', async () => {
    const described = fake()
    described.route('POST', () => ({ status: 400, json: { error_description: 'Invalid JWT' } }))
    await expect(playToken(described.context, ACCOUNT, 0)).rejects.toThrow(
      new Error('release: Google refused the service account: Invalid JWT')
    )
    const bare = fake()
    bare.route('POST', () => ({ status: 401, json: {} }))
    await expect(playToken(bare.context, ACCOUNT, 0)).rejects.toThrow(/account: 401$/)
    const tokenless = fake()
    tokenless.route('POST', () => ({ json: {} }))
    await expect(playToken(tokenless.context, ACCOUNT, 0)).rejects.toThrow(/account: 200$/)
  })

  it('talks to the Play Developer API and App Store Connect', () => {
    expect(PLAY).toBe('https://androidpublisher.googleapis.com')
    expect(ASC).toBe('https://api.appstoreconnect.apple.com')
  })

  const edits = `${PLAY}/androidpublisher/v3/applications/app.x/edits`

  it('calls each edits endpoint with the token', async () => {
    const { context, route, requests } = fake()
    route(`POST ${edits}/E:commit`, () => ({ json: {} }))
    route(`POST ${PLAY}/upload`, () => ({ json: { versionCode: 7 } }))
    route('POST', () => ({ json: { id: 'E' } }))
    route('GET', () => ({ json: { bundles: [{ versionCode: 5 }, { versionCode: 6 }] } }))
    route('PUT', () => ({ json: {} }))
    route('DELETE', () => ({ text: '' }))
    const play = playApi(context, 'T', 'app.x')
    expect(await play.insert()).toBe('E')
    expect(await play.bundles('E')).toEqual([5, 6])
    expect(await play.upload('E', Buffer.from('aab'))).toBe(7)
    await play.track('E', 'internal', 7, 'draft', null)
    await play.track('E', 'beta', 7, 'completed', [
      { locale: 'en-US', file: 'en.md', text: '• One' },
      { locale: 'de-DE', file: 'de.md', text: '• Eins' },
    ])
    await play.commit('E')
    await play.remove('E')
    expect(requests.map((request) => `${request.method} ${request.url}`)).toEqual([
      `POST ${edits}`,
      `GET ${edits}/E/bundles`,
      `POST ${PLAY}/upload/androidpublisher/v3/applications/app.x/edits/E/bundles?uploadType=media`,
      `PUT ${edits}/E/tracks/internal`,
      `PUT ${edits}/E/tracks/beta`,
      `POST ${edits}/E:commit`,
      `DELETE ${edits}/E`,
    ])
    expect(requests[0].headers).toEqual({ authorization: 'Bearer T' })
    expect(requests[2].headers).toEqual({ authorization: 'Bearer T', 'content-type': 'application/octet-stream' })
    expect(Buffer.from(requests[2].body as Uint8Array).toString()).toBe('aab')
    expect(requests[3].headers['content-type']).toBe('application/json')
    expect(JSON.parse(requests[3].body as string)).toEqual({
      track: 'internal',
      releases: [{ versionCodes: ['7'], status: 'draft' }],
    })
    expect(JSON.parse(requests[4].body as string)).toEqual({
      track: 'beta',
      releases: [
        {
          versionCodes: ['7'],
          status: 'completed',
          releaseNotes: [
            { language: 'en-US', text: '• One' },
            { language: 'de-DE', text: '• Eins' },
          ],
        },
      ],
    })
  })

  it('reads no bundles as none, and names a refusal', async () => {
    const { context, route } = fake()
    route('GET', () => ({ json: {} }))
    route('POST', () => ({ status: 403, json: { error: { message: 'no access' } } }))
    route('PUT', () => ({ status: 500, text: 'oops' }))
    const play = playApi(context, 'T', 'app.x')
    expect(await play.bundles('E')).toEqual([])
    await expect(play.insert()).rejects.toThrow(
      new Error('release: Play POST /androidpublisher/v3/applications/app.x/edits answered 403: no access')
    )
    await expect(play.track('E', 'beta', 1, 'completed', null)).rejects.toThrow(/tracks\/beta answered 500: oops$/)
  })

  const stub = (bundles: number[], uploaded = 7) => ({
    insert: vi.fn(async () => 'E'),
    remove: vi.fn(async () => {}),
    bundles: vi.fn(async () => bundles),
    upload: vi.fn(async () => uploaded),
    track: vi.fn(async () => {}),
    commit: vi.fn(async () => {}),
  })

  it('checks the versionCode is new, deleting its edit either way', async () => {
    const free = stub([5, 6])
    await checkVersionCode(free, 7)
    expect(free.remove).toHaveBeenCalledWith('E')
    const taken = stub([7])
    await expect(checkVersionCode(taken, 7)).rejects.toThrow(
      new Error('release: Play has versionCode 7 already - raise android.versionCode')
    )
    expect(taken.remove).toHaveBeenCalledWith('E')
  })

  it('publishes in one edit', async () => {
    const play = stub([])
    const notes = [{ locale: 'en-US', file: 'en.md', text: '• One' }]
    await publishBundle(play, Buffer.from('a'), 7, 'internal', 'completed', notes)
    expect(play.upload).toHaveBeenCalledWith('E', Buffer.from('a'))
    expect(play.track).toHaveBeenCalledWith('E', 'internal', 7, 'completed', notes)
    expect(play.commit).toHaveBeenCalledWith('E')
    expect(play.remove).not.toHaveBeenCalled()
  })

  it('deletes the edit when a step fails, keeping the first error', async () => {
    const wrong = stub([], 8)
    await expect(publishBundle(wrong, Buffer.from('a'), 7, 'internal', 'completed', null)).rejects.toThrow(
      new Error('release: Play read versionCode 8 from the bundle, not 7')
    )
    expect(wrong.track).not.toHaveBeenCalled()
    expect(wrong.remove).toHaveBeenCalledWith('E')
    const failing = stub([])
    failing.commit.mockRejectedValue(new Error('commit'))
    failing.remove.mockRejectedValue(new Error('remove'))
    await expect(publishBundle(failing, Buffer.from('a'), 7, 'internal', 'completed', null)).rejects.toThrow('commit')
  })
})
