import { afterEach, describe, expect, it, vi } from 'vitest'

import { SyncPausedError } from '../../src/sync/engine'
import { createMemoryAdapter } from '../../src/sync/memory'
import { U1, client, id, task } from './support/harness'
import { FakeServer } from './support/server'

// The names the engine shows the world - its database, its routes, its header - and what it does when
// the routes are not where it was told.

afterEach(() => {
  vi.unstubAllGlobals()
})

/** The fake server, reached as the engine's own `syncPath` and `protocolHeader` name it. */
function mountedAt(server: FakeServer, syncPath: string, header: string) {
  const base = server.fetchAs(() => U1)
  const seen: string[] = []
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(String(input))
    seen.push(url.pathname)
    const headers = new Headers(init?.headers)
    const version = headers.get(header)
    headers.delete(header)
    if (version !== null) headers.set('Sync-Protocol', version)
    if (url.pathname.startsWith(`${syncPath}/`)) url.pathname = url.pathname.slice(syncPath.length - '/sync'.length)
    else if (url.pathname.startsWith('/sync/')) return new Response('{}', { status: 404 })
    const response = await base(url, { ...init, headers })
    const answer = new Headers(response.headers)
    const echoed = answer.get('Sync-Protocol')
    if (echoed !== null) answer.set(header, echoed)
    return new Response(response.body, { status: response.status, headers: answer })
  }
  return { fetch, seen }
}

describe('the database name', () => {
  it('is `name` when given, for the store', async () => {
    const adapter = createMemoryAdapter()
    const open = vi.spyOn(adapter, 'open')
    await client(new FakeServer(), U1, { adapter, name: 'acme-tasks' })
    expect(open.mock.calls[0][0]).toBe('acme-tasks')
  })

  it('escapes a user unsafe in a file name by default', async () => {
    const adapter = createMemoryAdapter()
    const open = vi.spyOn(adapter, 'open')
    await client(new FakeServer(), 'ann:b/c', { adapter, as: () => U1 })
    expect(open.mock.calls[0][0]).toBe('sync-ann_3ab_2fc')
  })
})

describe('syncPath and protocolHeader', () => {
  it('reach a sync router mounted elsewhere, under another header', async () => {
    const server = new FakeServer()
    server.create('tasks', task(id(1)))
    const { fetch, seen } = mountedAt(server, '/v0/sync', 'Acme-Sync')
    const engine = await client(server, U1, { fetch, syncPath: '/v0/sync//', protocolHeader: 'Acme-Sync' })
    await engine.create('tasks', task(id(2)))
    await engine.syncFully()
    expect((await engine.query('tasks')).map((t) => t.id).sort()).toEqual([id(1), id(2)])
    expect(server.etagOf('tasks', id(2))).toBeDefined()
    expect(seen).toEqual(expect.arrayContaining(['/v0/sync/capabilities', '/v0/sync/push', '/v0/sync/changes']))
    expect(seen.some((path) => path.startsWith('/sync/'))).toBe(false)
  })
})

describe('a sync route that answers 404', () => {
  it('pauses the engine, naming the URL, for capabilities', async () => {
    const server = new FakeServer()
    const { fetch } = mountedAt(server, '/v0/sync', 'Sync-Protocol')
    const engine = await client(server, U1, { fetch })
    await engine.create('tasks', task(id(1)))
    const error = await engine.syncFully().catch((e: unknown) => e)
    expect(error).toBeInstanceOf(SyncPausedError)
    expect((error as Error).message).toBe(
      'sync: paused (not_found): http://api.test/sync/capabilities answered 404 - is the sync router mounted ' +
        "there? Set syncPath to where it is, and baseUrl to the API's origin"
    )
    expect(engine.status()).toMatchObject({ paused: 'not_found', error })
  })

  it('pauses the engine for the feed', async () => {
    const server = new FakeServer()
    const { fetch } = mountedAt(server, '/v0/sync', 'Sync-Protocol')
    const engine = await client(server, U1, { fetch, push: async () => ({ results: [] }) })
    const error = await engine.syncFully().catch((e: unknown) => e)
    expect((error as Error).message).toContain('http://api.test/sync/changes answered 404')
    expect(engine.status().paused).toBe('not_found')
  })

  it('pauses the engine for a push refused with 404', async () => {
    const server = new FakeServer()
    const engine = await client(server, U1, {
      push: async () => ({ results: [], refused: { status: 404, body: undefined, retryAfter: null } }),
    })
    await engine.create('tasks', task(id(1)))
    const error = await engine.syncFully().catch((e: unknown) => e)
    expect((error as Error).message).toContain('http://api.test/sync/push answered 404')
    expect(engine.status().paused).toBe('not_found')
  })
})

describe('without Web Crypto', () => {
  it('will not open, naming the polyfill', async () => {
    vi.stubGlobal('crypto', undefined)
    await expect(client(new FakeServer())).rejects.toThrow(
      'openSyncEngine: this runtime has neither crypto.randomUUID nor crypto.getRandomValues - pass ' +
        '`generateId and generateKey`, or install a polyfill: expo-crypto, or react-native-get-random-values, in React Native'
    )
    await expect(client(new FakeServer(), U1, { generateId: () => id(9) })).rejects.toThrow(TypeError)
    await expect(client(new FakeServer(), U1, { generateKey: () => 'k-1' })).rejects.toThrow(TypeError)
  })

  it('opens with both generators given', async () => {
    vi.stubGlobal('crypto', undefined)
    const engine = await client(new FakeServer(), U1, { generateId: () => id(9), generateKey: () => 'k-1' })
    await engine.create('tasks', { owner: U1, title: 't', done: false, project: null })
    expect((await engine.pendingEntries())[0]).toMatchObject({ key: 'k-1', id: id(9) })
  })

  it('names generateKey when crypto goes missing after the engine opened', async () => {
    const engine = await client(new FakeServer(), U1, { generateId: () => id(9) })
    vi.stubGlobal('crypto', undefined)
    await expect(engine.create('tasks', task(id(1)))).rejects.toThrow(
      /^openSyncEngine: this runtime has neither .* pass `generateKey`, or install a polyfill/
    )
  })

  it('keys a write from getRandomValues where randomUUID is missing', async () => {
    const real = globalThis.crypto
    vi.stubGlobal('crypto', { getRandomValues: (bytes: Uint8Array) => real.getRandomValues(bytes) })
    const engine = await client(new FakeServer())
    await engine.create('tasks', task(id(1)))
    expect((await engine.pendingEntries())[0].key).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
    )
  })
})
