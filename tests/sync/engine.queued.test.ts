import { describe, expect, expectTypeOf, it, vi } from 'vitest'

import { type SyncEngineOptions, openSyncEngine } from '../../src/sync/engine'
import { createMemoryAdapter } from '../../src/sync/memory'
import { memoryEngine } from '../../src/sync/memoryEngine'
import type { PushStrategy } from '../../src/sync/push'
import { type Tables, U1, id, task } from './support/harness'
import { FakeServer, MODELS } from './support/server'

// Edits of rows the device does not keep: `queued` and `queueUpdate`.

type Person = { id: string; name: string; phone: string; labels: string[] }
type Queued = { users: Person; texts: { slug: string; body: unknown } }

const ANN: Person = { id: 'u1', name: 'Ann', phone: '1', labels: ['a', 'b'] }
const on = { row: ANN, etag: '"1"' }

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(status === 204 ? null : JSON.stringify(body), { status, headers })
const changed = (fields: Partial<Person>, etag = '"2"') => ({ body: { ...ANN, ...fields }, etag })
const refused = ({ body, etag }: { body: unknown; etag: string }) =>
  json(412, { detail: 'x', code: 'precondition_failed', current: body }, { ETag: etag })
const saved = ({ body, etag }: { body: unknown; etag: string }) => json(200, body, { ETag: etag })

interface Sent {
  method: string
  path: string
  match: string | null
  key: string | null
  body: Record<string, unknown>
}

/** An engine whose queued edits get `answers` in turn, and whose synced models have a server of their own. */
async function open(answers: Array<Response | Error> = [], options: Partial<SyncEngineOptions> = {}) {
  const server = new FakeServer()
  const base = server.fetchAs(() => U1)
  const sent: Sent[] = []
  const paths: string[] = []
  const engine = await openSyncEngine<Tables, Queued>({
    adapter: createMemoryAdapter(),
    user: U1,
    resources: Object.values(MODELS),
    queued: {
      users: { path: '/v0/users/', unordered: ['labels'] },
      texts: { path: '/v0/texts/', primary_key: 'slug' },
    },
    baseUrl: 'http://api.test',
    locks: null,
    broadcast: false,
    fetch: async (input, init) => {
      const { pathname } = new URL(String(input))
      paths.push(pathname)
      if (!pathname.startsWith('/v0/users/') && !pathname.startsWith('/v0/texts/')) return base(input, init)
      const headers = new Headers(init?.headers)
      sent.push({
        ...{ method: init!.method!, path: pathname, match: headers.get('If-Match') },
        ...{ key: headers.get('Idempotency-Key'), body: JSON.parse(String(init!.body)) },
      })
      const answer = answers.shift()
      if (answer === undefined) throw new Error('an edit more than the test answers')
      if (answer instanceof Error) throw answer
      return answer
    },
    ...options,
  })
  const entries = () => engine.pendingEntries()
  return { engine, server, sent, paths, entries, answers }
}

describe('queueing an edit', () => {
  it('keeps the values changed, old and new, and nothing else of the row', async () => {
    const { engine, entries } = await open([], { generateKey: () => 'k', now: () => 5 })
    await engine.queueUpdate('users', 'u1', { id: 'other', name: 'Anna' }, { ...on, label: 'Ann: name' })
    expect(await entries()).toStrictEqual([
      {
        ...{ seq: 1, model: 'users', id: 'u1', method: 'PATCH', body: { name: 'Anna' }, base: { name: 'Ann' } },
        ...{ etag: '"1"', label: 'Ann: name', key: 'k', protocol: 1, state: 'pending', attempts: 0, createdAt: 5 },
      },
    ])
    await engine.queueUpdate('texts', 't', { body: 1 }, { row: { slug: 't', body: 0 }, etag: '"9"' })
    const [, text] = await entries()
    expect(text).toMatchObject({ body: { body: 1 }, base: { body: 0 }, etag: '"9"' })
    expect('label' in text).toBe(false)
  })

  it('folds a second edit into one still waiting, on the version of the first', async () => {
    const { engine, entries } = await open()
    await engine.queueUpdate('users', 'u1', { name: 'Anna' }, { ...on, label: 'name' })
    await engine.queueUpdate('users', 'u1', { name: 'Anne', phone: '2' }, { row: { ...ANN, name: 'X' }, etag: '"5"' })
    expect(await entries()).toMatchObject([
      { body: { name: 'Anne', phone: '2' }, base: { name: 'Ann', phone: '1' }, etag: '"1"', label: 'name' },
    ])
    await engine.queueUpdate('users', 'u1', { phone: '3' }, { ...on, label: 'name and phone' })
    expect(await entries()).toMatchObject([{ base: { phone: '1' }, label: 'name and phone' }])
    await engine.queueUpdate('users', 'u2', { name: 'B' }, on)
    expect(await entries()).toHaveLength(2)
  })

  it('takes only the models named, and an edit with an etag', async () => {
    const { engine, entries } = await open()
    const loose = engine as unknown as { queueUpdate: (...args: unknown[]) => Promise<void> }
    await expect(loose.queueUpdate('tasks', 'x', {}, on)).rejects.toThrow('sync: tasks is not among the queued models')
    await expect(engine.withQueued('nope' as 'users', ANN)).rejects.toThrow('sync: nope is not among the queued models')
    await expect(engine.queueUpdate('users', 'u1', {}, { ...on, etag: '' })).rejects.toThrow(
      'sync: a queued edit of users needs the etag of the row it was made on'
    )
    expect(await entries()).toEqual([])
    const none = await memoryEngine({ resources: [] })
    await expect(none.withQueued('users' as never, ANN as never)).rejects.toThrow('not among the queued models')
  })

  it('refuses a name that is synced', async () => {
    await expect(open([], { queued: { tasks: { path: '/x/' } } })).rejects.toThrow(
      "sync: tasks is synced, and so it can't be among the queued models"
    )
  })

  it('types the names and the fields', async () => {
    const { engine } = await open()
    expectTypeOf(engine.queueUpdate).parameter(0).toEqualTypeOf<'users' | 'texts'>()
    expectTypeOf(await engine.withQueued('users', ANN)).toEqualTypeOf<Person>()
    const plain = await memoryEngine<Tables>()
    expectTypeOf(plain.queueUpdate).parameter(0).toEqualTypeOf<never>()
    expectTypeOf(plain.pendingFor).parameter(0).toEqualTypeOf<keyof Tables>()
  })

  it('shows a loaded row with its edits on top, and tells who shows one', async () => {
    const { engine } = await open()
    const heard: string[][] = []
    engine.subscribe((event) => heard.push(event.models))
    await engine.queueUpdate('users', 'u1', { name: 'Anna' }, on)
    expect(heard).toEqual([['users']])
    expect(await engine.withQueued('users', ANN)).toEqual({ ...ANN, name: 'Anna' })
    expect(await engine.withQueued('users', { ...ANN, id: 'u2' })).toEqual({ ...ANN, id: 'u2' })
    await engine.queueUpdate('texts', 't', { body: 1 }, { row: {}, etag: '"1"' })
    expect(await engine.withQueued('texts', { slug: 't', body: 0 })).toEqual({ slug: 't', body: 1 })
    expect(await engine.pendingFor('users', 'u1')).toHaveLength(1)
  })

  it('counts as unsent, stops a wipe, and waits while offline', async () => {
    const { engine, sent } = await open()
    await engine.goOffline()
    await engine.queueUpdate('users', 'u1', { name: 'Anna' }, on)
    await vi.waitFor(() => expect(engine.status().pending).toBe(1))
    await expect(engine.wipe()).rejects.toMatchObject({ pending: 1 })
    await expect(engine.sync()).rejects.toMatchObject({ name: 'OfflineModeError' })
    expect(sent).toEqual([])
  })

  it('can be cancelled while it waits', async () => {
    const { engine, entries } = await open()
    await engine.queueUpdate('users', 'u1', { name: 'Anna' }, on)
    const heard: string[][] = []
    engine.subscribe((event) => heard.push(event.models))
    expect(await engine.discardPending(1)).toBe(true)
    expect(heard).toEqual([['users']])
    expect(await entries()).toEqual([])
    expect(await engine.withQueued('users', ANN)).toEqual(ANN)
  })

  it('starts a sync after the debounce, as a synced write does', async () => {
    const { engine, sent } = await open([saved(changed({ name: 'Anna' }))], { debounce: 0 })
    engine.start()
    await engine.sync()
    await engine.queueUpdate('users', 'u1', { name: 'Anna' }, on)
    await vi.waitFor(() => expect(sent).toHaveLength(1))
    await vi.waitFor(async () => expect(await engine.pendingEntries()).toEqual([]))
    engine.close()
  })
})

describe('sending queued edits', () => {
  it('sends a PATCH on the version loaded, and keeps nothing once it lands', async () => {
    const { engine, sent, entries } = await open([saved(changed({ name: 'Anna' })), json(204, null)])
    await engine.queueUpdate('users', 'u1', { name: 'Anna' }, on)
    await engine.queueUpdate('texts', 't', { body: 1 }, { row: {}, etag: '"9"' })
    const keys = (await entries()).map(({ key }) => key)
    const heard: string[][] = []
    engine.subscribe((event) => heard.push(event.models))
    await engine.syncFully()
    expect(sent).toEqual([
      { method: 'PATCH', path: '/v0/users/u1/', match: '"1"', key: keys[0], body: { name: 'Anna' } },
      { method: 'PATCH', path: '/v0/texts/t/', match: '"9"', key: keys[1], body: { body: 1 } },
    ])
    expect(await entries()).toEqual([])
    expect(heard).toContainEqual(['users', 'texts'])
    expect(await engine.withQueued('users', ANN)).toEqual(ANN)
  })

  it('goes by REST beside synced writes that go by the push route, whose size limit is not its own', async () => {
    const { engine, server, paths } = await open([saved(changed({ name: 'x' }))])
    server.push.max_bytes = 400
    await engine.queueUpdate('users', 'u1', { name: 'x'.repeat(500) }, on)
    await engine.create('tasks', task(id(1)))
    await engine.syncFully()
    expect(server.rows.get('tasks')?.size).toBe(1)
    expect(paths.filter((path) => path !== '/sync/changes')).toEqual([
      ...['/sync/capabilities', '/sync/push', '/v0/users/u1/'],
    ])
    expect(await engine.pendingCounts()).toEqual({ pending: 0, sending: 0, conflicts: 0, dead: 0 })
  })

  it("gives a project's own strategy only the synced writes", async () => {
    const models: string[] = []
    const push: PushStrategy = async (all) => {
      models.push(...all.map(({ model }) => model))
      return { results: all.map(({ key, body }) => ({ key, status: 200, etag: '"1"', data: body })) }
    }
    const { engine, sent } = await open([saved(changed({ name: 'x' }))], { push })
    await engine.create('tasks', task(id(1)))
    await engine.queueUpdate('users', 'u1', { name: 'x' }, on)
    await engine.syncFully()
    expect(models).toEqual(['tasks'])
    expect(sent).toHaveLength(1)
  })

  it('sends an edit made while the last was out on the version that made', async () => {
    const first = saved(changed({ name: 'Anna' }, '"2"'))
    const all = await open([first, saved(changed({ name: 'Anne' }, '"3"'))])
    const { engine } = all
    await engine.queueUpdate('users', 'u1', { name: 'Anna' }, on)
    const text = first.text.bind(first)
    first.text = async () => {
      await engine.queueUpdate('users', 'u1', { name: 'Anne' }, on)
      await engine.queueUpdate('users', 'u2', { name: 'B' }, on)
      expect((await all.entries())[1]).toMatchObject({ base: { name: 'Anna' }, etag: '"1"' })
      return text()
    }
    all.answers.push(saved(changed({})))
    await engine.sync()
    expect(all.sent.map(({ path, match }) => [path, match])).toEqual([
      ['/v0/users/u1/', '"1"'],
      ['/v0/users/u1/', '"2"'],
      ['/v0/users/u2/', '"1"'],
    ])
  })

  it('leaves the version of a later edit when the answer names none', async () => {
    const first = json(200, ANN)
    const { engine, sent, answers } = await open([first])
    await engine.queueUpdate('users', 'u1', { name: 'Anna' }, on)
    const text = first.text.bind(first)
    first.text = async () => {
      await engine.queueUpdate('users', 'u1', { name: 'Anne' }, on)
      return text()
    }
    answers.push(saved(changed({ name: 'Anne' })))
    await engine.sync()
    expect(sent.map(({ match }) => match)).toEqual(['"1"', '"1"'])
  })

  it('keeps an edit without an answer, under the same key', async () => {
    const { engine, sent, answers } = await open([new TypeError('fetch failed')])
    await engine.queueUpdate('users', 'u1', { name: 'Anna' }, on)
    await engine.sync()
    expect(await engine.pendingCounts()).toMatchObject({ pending: 1, dead: 0 })
    answers.push(saved(changed({ name: 'Anna' })))
    await engine.sync()
    expect(sent[1]).toEqual(sent[0])
  })
})

describe('a queued edit refused', () => {
  it('goes again by itself when nobody touched its fields, lists compared without their order', async () => {
    const { engine, sent, entries } = await open([
      refused(changed({ phone: '9', labels: ['b', 'a'] }, '"7"')),
      saved(changed({}, '"8"')),
    ])
    await engine.queueUpdate('users', 'u1', { labels: ['a', 'c'] }, on)
    await engine.sync()
    expect(sent.map(({ match }) => match)).toEqual(['"1"', '"7"'])
    expect(sent[1].key).not.toBe(sent[0].key)
    expect(await entries()).toEqual([])
  })

  it('counts as done when the server already has its values', async () => {
    const { engine, sent } = await open([refused(changed({ name: 'Anna', labels: ['c', 'a'], phone: '9' }))])
    await engine.queueUpdate('users', 'u1', { name: 'Anna', labels: ['a', 'c'] }, on)
    await engine.sync()
    expect(sent).toHaveLength(1)
    expect(await engine.pendingCounts()).toEqual({ pending: 0, sending: 0, conflicts: 0, dead: 0 })
  })

  it('is not done when the server has only some of its values', async () => {
    const { engine, entries } = await open([refused(changed({ name: 'Anna', phone: '9' }))])
    await engine.queueUpdate('users', 'u1', { name: 'Anna', phone: '2' }, on)
    await engine.sync()
    expect(await entries()).toMatchObject([{ state: 'conflict', conflict: { current: { name: 'Anna', phone: '9' } } }])
  })

  it("is a conflict when somebody did, holding only the server's values of its fields", async () => {
    const { engine, sent, entries, answers } = await open([refused(changed({ name: 'Theirs', phone: '9' }, '"7"'))])
    await engine.queueUpdate('users', 'u1', { name: 'Anna' }, on)
    await engine.sync()
    const [entry] = await entries()
    expect(entry).toMatchObject({ state: 'conflict', body: { name: 'Anna' }, base: { name: 'Ann' } })
    expect(entry.conflict).toStrictEqual({ current: { name: 'Theirs' }, etag: '"7"' })
    expect(await engine.withQueued('users', ANN)).toMatchObject({ name: 'Anna' })
    await engine.keepMine(entry.seq)
    expect((await entries())[0]).toMatchObject({ state: 'pending', base: { name: 'Theirs' }, etag: '"7"' })
    answers.push(saved(changed({ name: 'Anna' })))
    await engine.sync()
    expect(sent[1]).toMatchObject({ match: '"7"', body: { name: 'Anna' } })
    expect(await entries()).toEqual([])
  })

  it('leaves a synced write to the version its row has, when kept', async () => {
    const { engine, server, entries } = await open()
    await engine.create('tasks', task(id(1)))
    await engine.sync()
    server.update('tasks', id(1), { title: 'theirs' })
    await engine.update('tasks', id(1), { title: 'mine' })
    await engine.sync()
    await engine.keepMine((await entries())[0].seq)
    expect('etag' in (await entries())[0]).toBe(false)
  })

  it('gives way to theirs', async () => {
    const { engine, entries } = await open([refused(changed({ name: 'Theirs' }))])
    await engine.queueUpdate('users', 'u1', { name: 'Anna' }, on)
    await engine.sync()
    await engine.takeTheirs((await entries())[0].seq)
    expect(await entries()).toEqual([])
    expect(await engine.withQueued('users', ANN)).toEqual(ANN)
  })

  it('is a conflict without values when the user may no longer read the row', async () => {
    const { engine, sent, entries, answers } = await open([
      refused({ body: null, etag: '"7"' }),
      json(412, { current: null }),
    ])
    await engine.queueUpdate('users', 'u1', { name: 'Anna' }, on)
    await engine.sync()
    expect((await entries())[0].conflict).toStrictEqual({ current: {}, etag: '"7"', hidden: true })
    await engine.keepMine(1)
    expect((await entries())[0]).toMatchObject({ base: { name: 'Ann' }, etag: '"7"' })
    await engine.sync()
    // No version named: the one it was sent against stays.
    expect((await entries())[0].conflict).toStrictEqual({ current: {}, etag: '"7"', hidden: true })
    await engine.keepMine(1)
    answers.push(json(404, { detail: 'x' }))
    await engine.sync()
    expect(sent.map(({ match }) => match)).toEqual(['"1"', '"7"', '"7"'])
    expect(await engine.deadLetters()).toMatchObject([{ status: 404, reason: 'rejected' }])
  })

  it('is a dead letter when the answer names no version, or no row', async () => {
    const { engine } = await open([json(412, { current: { ...ANN, phone: '9' } }), json(412, {}, { ETag: '"2"' })])
    await engine.queueUpdate('users', 'u1', { name: 'Anna' }, on)
    await engine.queueUpdate('users', 'u2', { name: 'Anna' }, on)
    await engine.sync()
    expect(await engine.deadLetters()).toMatchObject([{ status: 412 }, { status: 412 }])
  })

  it('is a dead letter to send again when the user must confirm who they are, and the rest goes on', async () => {
    const proof = { code: 'reauthentication_required', detail: 'x' }
    const { engine, sent, answers } = await open([json(401, proof), json(403, proof), saved(changed({}))])
    for (const user of ['u1', 'u2', 'u3']) await engine.queueUpdate('users', user, { name: 'Anna' }, on)
    await engine.sync()
    expect(sent).toHaveLength(3)
    expect(engine.status().paused).toBeNull()
    expect(await engine.deadLetters()).toMatchObject([
      { status: 401, errors: proof, entry: { id: 'u1' } },
      { status: 403, errors: proof, entry: { id: 'u2' } },
    ])
    await engine.retryDead(1)
    await engine.discardDead(2)
    answers.push(saved(changed({ name: 'Anna' })))
    await engine.sync()
    expect(sent[3]).toMatchObject({ path: '/v0/users/u1/', match: '"1"', body: { name: 'Anna' } })
    expect(await engine.pendingCounts()).toEqual({ pending: 0, sending: 0, conflicts: 0, dead: 0 })
  })

  it('pauses the queue when the login is over', async () => {
    const { engine } = await open([json(401, { code: 'not_authenticated' })])
    await engine.queueUpdate('users', 'u1', { name: 'Anna' }, on)
    await engine.sync()
    expect(engine.status().paused).toBe('unauthorized')
    expect(await engine.pendingCounts()).toMatchObject({ pending: 1, dead: 0 })
  })

  it('is a dead letter once the app no longer takes its model', async () => {
    const adapter = createMemoryAdapter()
    const first = await open([], { adapter })
    await first.engine.queueUpdate('users', 'u1', { name: 'Anna' }, on)
    first.engine.close()
    const { engine } = await open([], { adapter, queued: undefined })
    await engine.sync()
    expect(await engine.deadLetters()).toMatchObject([{ entry: { model: 'users' } }])
  })
})
