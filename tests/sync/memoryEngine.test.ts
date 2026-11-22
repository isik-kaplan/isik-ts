import { describe, expect, it, vi } from 'vitest'

import { SyncUnreachableError } from '../../src/sync/engine'
import { createMemoryAdapter } from '../../src/sync/memory'
import { memoryEngine, noServer } from '../../src/sync/memoryEngine'
import { type Tables, U1, id, task } from './support/harness'
import { FakeServer, MODELS, openAPIDocument } from './support/server'

describe('memoryEngine', () => {
  it('reads and writes in memory, unstarted, and fails a sync at once rather than hanging', async () => {
    const engine = await memoryEngine<Tables>({ document: openAPIDocument() })
    await engine.create('tasks', task(id(1)))
    expect(await engine.query('tasks')).toEqual([task(id(1))])
    expect(await engine.pendingCounts()).toMatchObject({ pending: 1 })
    await engine.sync()
    expect(engine.status()).toMatchObject({ online: false, syncing: false })
    await expect(engine.syncFully()).rejects.toBeInstanceOf(SyncUnreachableError)
    await engine.close()
  })

  it("takes any of openSyncEngine's options in place of its defaults", async () => {
    const server = new FakeServer()
    const adapter = createMemoryAdapter()
    const engine = await memoryEngine<Tables>({
      resources: Object.values(MODELS),
      user: U1,
      adapter,
      baseUrl: 'http://api.test/',
      fetch: server.fetchAs(() => U1),
    })
    await engine.create('tasks', task(id(1)))
    await engine.syncFully()
    expect(await engine.pendingCounts()).toMatchObject({ pending: 0 })
    await engine.close()
  })

  it('opens with no options at all, over no resources', async () => {
    const engine = await memoryEngine()
    expect(engine.resources.size).toBe(0)
    await engine.close()
  })
})

describe('noServer', () => {
  it('rejects, naming the way to give the engine a server', async () => {
    await expect(noServer('http://test/sync/changes')).rejects.toThrow(
      'memoryEngine: there is no server - pass `fetch` to give it one'
    )
    await expect(noServer('x')).rejects.toBeInstanceOf(TypeError)
  })

  it('is what a memoryEngine reaches the server with, at http://test', async () => {
    const spy = vi.fn(noServer)
    const engine = await memoryEngine({ document: openAPIDocument(), fetch: spy })
    await expect(engine.syncFully()).rejects.toBeInstanceOf(SyncUnreachableError)
    expect(String(spy.mock.calls[0][0])).toMatch(/^http:\/\/test\//)
    await engine.close()
  })

  // Two engines in one test are two devices, not two tabs of one: neither hears the other's writes.
  it('tells no other engine of its writes', async () => {
    const a = await memoryEngine<Tables>({ document: openAPIDocument() })
    const b = await memoryEngine<Tables>({ document: openAPIDocument() })
    const heard = vi.fn()
    b.subscribe(heard)
    await a.create('tasks', task(id(1)))
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(heard).not.toHaveBeenCalled()
    await a.close()
    await b.close()
  })
})
