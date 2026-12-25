import { describe, expect, it } from 'vitest'

import { DependentWritesError } from '../../src/sync/engine'
import { type PushStrategy, batchPush } from '../../src/sync/push'
import { U1, client, id, task } from './support/harness'
import { FakeServer } from './support/server'

/** An engine holding task 1 as the server has it. */
async function synced(options: Parameters<typeof client>[2] = {}) {
  const server = new FakeServer()
  const engine = await client(server, U1, options)
  await engine.create('tasks', task(id(1)))
  await engine.sync()
  const seqs = async () => (await engine.pendingEntries()).map(({ seq }) => seq)
  return { server, engine, seqs }
}

describe('discardPending', () => {
  it("puts the row back to the server's copy, for a change and for a delete", async () => {
    const { engine, seqs } = await synced()
    await engine.update('tasks', id(1), { title: 'mine' })
    const heard: unknown[] = []
    engine.subscribe((event) => heard.push(event))
    expect(await engine.discardPending((await seqs())[0])).toBe(true)
    expect(heard).toEqual([{ models: ['tasks'], outbox: true }])
    expect(await engine.get('tasks', id(1))).toEqual(task(id(1)))
    await engine.remove('tasks', id(1))
    expect(await engine.discardPending((await seqs())[0])).toBe(true)
    expect(await engine.get('tasks', id(1))).toEqual(task(id(1)))
    expect(await seqs()).toEqual([])
  })

  it('forgets a row only this device had', async () => {
    const { engine, seqs } = await synced()
    await engine.create('tasks', task(id(2)))
    await engine.create('tasks', task(id(3)))
    expect(await engine.discardPending((await seqs())[0])).toBe(true)
    expect(await engine.get('tasks', id(2))).toBeUndefined()
    expect(await engine.get('tasks', id(3))).toBeDefined()
  })

  it('changes nothing when the write no longer waits', async () => {
    const { server, engine, seqs } = await synced()
    expect(await engine.discardPending(1)).toBe(false)
    server.update('tasks', id(1), { title: 'theirs' })
    await engine.update('tasks', id(1), { title: 'mine' })
    await engine.sync()
    const [seq] = await seqs()
    expect(await engine.discardPending(seq)).toBe(false)
    expect(await engine.pendingEntries()).toMatchObject([{ state: 'conflict' }])
  })

  it('leaves a write being sent, and takes the one made after it', async () => {
    let during: () => Promise<void> = async () => undefined
    const push: PushStrategy = async (entries, context) => {
      await during()
      return batchPush(entries, context)
    }
    const { engine, seqs } = await synced({ push })
    await engine.update('tasks', id(1), { title: 'one' })
    during = async () => {
      during = async () => undefined
      await engine.update('tasks', id(1), { title: 'two' })
      const [sending, waiting] = await seqs()
      expect(await engine.discardPending(sending)).toBe(false)
      expect(await engine.discardPending(waiting)).toBe(true)
      expect(await engine.get('tasks', id(1))).toMatchObject({ title: 'one' })
    }
    await engine.sync()
    expect(await seqs()).toEqual([])
  })

  /** Two writes to one row, both waiting: the first got no answer after the second was made. */
  async function twoWaiting(first: 'create' | 'update') {
    let during: (() => Promise<unknown>) | null = null
    const push: PushStrategy = async (entries, context) => {
      if (during === null) return batchPush(entries, context)
      await during()
      throw new TypeError('fetch failed')
    }
    const all = await synced({ push })
    const row = first === 'create' ? id(2) : id(1)
    if (first === 'create') await all.engine.create('tasks', task(row))
    else await all.engine.update('tasks', row, { title: 'one' })
    during = () => all.engine.update('tasks', row, { title: 'two', done: true })
    await all.engine.sync()
    const [one, two] = await all.engine.pendingEntries()
    expect([one.state, two.state]).toEqual(['pending', 'pending'])
    return { ...all, one, two }
  }

  it('gives a later write to the row the values this one was made on', async () => {
    const { engine, one, two } = await twoWaiting('update')
    expect(two.base).toEqual({ title: 'one', done: false })
    expect(await engine.discardPending(one.seq)).toBe(true)
    const [left] = await engine.pendingEntries()
    expect(left).toEqual({ ...two, base: { title: one.base.title, done: false } })
    expect(await engine.get('tasks', id(1))).toMatchObject({ title: 'two', done: true })
  })

  it('leaves an earlier write to the row as it is', async () => {
    const { engine, one, two } = await twoWaiting('update')
    expect(await engine.discardPending(two.seq)).toBe(true)
    expect(await engine.pendingEntries()).toEqual([one])
    expect(await engine.get('tasks', id(1))).toMatchObject({ title: 'one', done: false })
  })

  it('takes the later writes to a row with its create, and only those', async () => {
    const { engine, one } = await twoWaiting('create')
    await engine.update('tasks', id(1), { title: 'x' })
    await engine.create('projects', { id: one.id, owner: U1, name: 'same id, another model' })
    expect(await engine.discardPending(one.seq)).toBe(true)
    expect((await engine.pendingEntries()).map(({ model, id: row }) => [model, row])).toEqual([
      ['tasks', id(1)],
      ['projects', one.id],
    ])
    expect(await engine.get('tasks', one.id)).toBeUndefined()
  })

  it('refuses a create other rows wait for, naming their writes, and takes it once they are gone', async () => {
    const { engine, seqs } = await synced()
    const project = await engine.create('projects', { owner: U1, name: 'p' })
    await engine.create('tasks', task(id(2), { project: project.id }))
    await engine.update('tasks', id(1), { project: project.id })
    const [create, ...waiting] = await seqs()
    const error = await engine.discardPending(create).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(DependentWritesError)
    expect(error).toMatchObject({
      ...{ name: 'DependentWritesError', seqs: waiting },
      message: `sync: other queued writes need this row (${waiting.join(', ')}) - cancel them first`,
    })
    expect(await seqs()).toEqual([create, ...waiting])
    for (const seq of [...waiting, create]) expect(await engine.discardPending(seq)).toBe(true)
    expect(await engine.count('projects')).toBe(0)
  })

  it('takes a change though another write names its row', async () => {
    const { engine, seqs } = await synced()
    await engine.create('projects', { id: id(5), owner: U1, name: 'p' })
    await engine.sync()
    await engine.update('projects', id(5), { name: 'q' })
    await engine.update('tasks', id(1), { project: id(5) })
    expect(await engine.discardPending((await seqs())[0])).toBe(true)
  })
})
