import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  type ReferenceGroup,
  type ReferenceKind,
  type ReferenceSearchOptions,
  type ReferenceSearchRequest,
  type ReferenceShown,
  type ResolvedReference,
  createReferenceSearch,
  displayReference,
  findReference,
  referenceFilterId,
  referenceHref,
  referenceOptionId,
} from '../../src/richtext/references'

const NAME = { key: 'name', label: 'Name' }
const EMAIL = { key: 'email', label: 'Email' }

const person: ReferenceKind = {
  kind: 'person',
  label: 'People',
  mentions: [{ opens: '@', closes: null }],
  shows: [NAME, EMAIL],
  filters: [{ name: 'team', label: 'Team' }],
}
const project: ReferenceKind = { ...person, kind: 'project', label: 'Projects', shows: [NAME], filters: [] }

const ann: ResolvedReference = { kind: 'person', id: '1', show: 'name', text: 'Ann', href: '/people/1', hidden: false }

describe('findReference', () => {
  it('matches kind, id and show together', () => {
    const others = [
      { ...ann, kind: 'project' },
      { ...ann, id: '2' },
      { ...ann, show: 'email' },
    ]
    expect(findReference([...others, ann], ann)).toBe(ann)
    expect(findReference(others, ann)).toBeUndefined()
  })
})

describe('referenceHref', () => {
  it('keeps an http(s) address as it is, with or without a base', () => {
    for (const href of ['http://a.com', 'https://a.com/x?y=1#z', 'HTTPS://A.com']) {
      expect(referenceHref(href)).toBe(href)
      expect(referenceHref(href, 'https://site.com')).toBe(href)
    }
  })

  it('puts a path of the site after the base, whose trailing slashes go', () => {
    expect(referenceHref('/people/1')).toBe('/people/1')
    expect(referenceHref('/')).toBe('/')
    expect(referenceHref('/people/1', 'https://site.com')).toBe('https://site.com/people/1')
    expect(referenceHref('/people/1', 'https://site.com/app//')).toBe('https://site.com/app/people/1')
  })

  it('refuses everything else', () => {
    const unsafe = [
      'javascript:alert(1)',
      '//evil.com',
      '/\\evil.com',
      'people/1',
      '',
      ' https://a.com',
      'x https://a.com',
    ]
    for (const href of [...unsafe, 'x/a', '/\t/evil.com', 'https://a.com/\n', 'mailto:a@b.c', 'https:/a.com']) {
      expect(referenceHref(href, 'https://site.com'), href).toBeNull()
    }
    expect(referenceHref(null, 'https://site.com')).toBeNull()
  })
})

describe('displayReference', () => {
  const attrs = { kind: 'person', id: '1', show: 'name', text: 'Old name' }

  it('reads as the resolved text and a safe address', () => {
    expect(displayReference(attrs, [ann])).toEqual({ text: 'Ann', href: '/people/1' })
    expect(displayReference(attrs, [ann], { baseUrl: 'https://s.com' }).href).toBe('https://s.com/people/1')
    expect(displayReference(attrs, [{ ...ann, href: 'javascript:x' }]).href).toBeNull()
  })

  it('reads as its own text without an address when nothing was resolved', () => {
    expect(displayReference(attrs, [])).toEqual({ text: 'Old name', href: null })
  })

  it("shows the list's text and never an address when hidden", () => {
    expect(displayReference(attrs, [{ ...ann, text: 'A person', hidden: true }])).toEqual({
      text: 'A person',
      href: null,
    })
  })
})

describe('referenceOptionId', () => {
  it('names an option, or one way to show it, without spaces', () => {
    expect(referenceOptionId('person', 'a b:c')).toBe('reference:person:a%20b%3Ac')
    expect(referenceOptionId('person', '1', 'name')).toBe('reference:person:1:name')
  })
})

const DEBOUNCE = 200

/** A search whose every answer the test gives. */
async function setUp(options: Partial<ReferenceSearchOptions> = {}, open = true) {
  const asked: Array<
    ReferenceSearchRequest & {
      answer: (groups: Array<Partial<ReferenceGroup>>) => Promise<void>
      fail: (error?: unknown) => Promise<void>
    }
  > = []
  const targets: Array<{
    at: string[]
    answer: (shows: ReferenceShown[]) => Promise<void>
    fail: () => Promise<void>
  }> = []
  const flush = () => vi.advanceTimersByTimeAsync(0)
  const search = createReferenceSearch({
    kinds: async () => [person, project],
    search: (request) =>
      new Promise((resolve, reject) => {
        asked.push({
          ...request,
          answer: async (groups) => {
            resolve({
              groups: groups.map((each) => ({ label: '', shows: [], results: [], next: null, ...each }) as never),
            })
            await flush()
          },
          fail: async (error = new Error('down')) => {
            reject(error)
            await flush()
          },
        })
      }),
    target: (...at) =>
      new Promise((resolve, reject) => {
        targets.push({
          at,
          answer: async (shows) => {
            resolve({ shows })
            await flush()
          },
          fail: async () => {
            reject(new Error('down'))
            await flush()
          },
        })
      }),
    ...options,
  })
  await search.load()
  if (open) {
    search.open(['person', 'project'], '')
    await flush()
  }
  const group = (kind: string) => search.getState().groups.find((each) => each.kind === kind)!
  return { search, asked, targets, flush, group, state: search.getState }
}

const people = (...ids: string[]) => ({ kind: 'person', results: ids.map((id) => ({ id, text: `P${id}` })) })
const projects = (...ids: string[]) => ({ kind: 'project', results: ids.map((id) => ({ id, text: `J${id}` })) })

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

describe('createReferenceSearch: the kinds', () => {
  it('starts closed and idle, fetching nothing', () => {
    const kinds = vi.fn()
    const search = createReferenceSearch({ kinds, search: vi.fn(), target: vi.fn() })
    expect(search.getState()).toEqual({
      ...{ kinds: [], kindsStatus: 'idle', open: false, query: '', groups: [] },
      ...{ active: null, activeId: null, moved: false, shows: null, filters: null },
    })
    expect(search.findTyped).toBeNull()
    expect(kinds).not.toHaveBeenCalled()
  })

  it('loads them, and drops those it had when loading again', async () => {
    const { search, state } = await setUp({}, false)
    expect(state()).toMatchObject({ kindsStatus: 'ready', kinds: [person, project] })
    const loading = search.load()
    expect(state()).toMatchObject({ kindsStatus: 'loading', kinds: [] })
    await loading
    expect(state().kinds).toEqual([person, project])
  })

  it('keeps only those asked for, typed as the app says', async () => {
    const mentions = [{ opens: '[[', closes: ']]' }]
    const { state } = await setUp({ only: ['person'], mentions: { person: mentions } }, false)
    expect(state().kinds).toEqual([{ ...person, mentions }])
    expect((await setUp({ mentions: { person: mentions } }, false)).state().kinds[1]).toEqual(project)
  })

  it('says when it failed, and an earlier answer or failure never replaces a later one', async () => {
    const answers: Array<{ resolve: (kinds: ReferenceKind[]) => void; reject: () => void }> = []
    const kinds = () => new Promise<ReferenceKind[]>((resolve, reject) => answers.push({ resolve, reject }))
    const search = createReferenceSearch({ kinds, search: vi.fn(), target: vi.fn() })
    const loads = [search.load(), search.load(), search.load()]
    answers[2].resolve([person])
    await loads[2]
    answers[0].resolve([project])
    answers[1].reject()
    await Promise.all(loads)
    expect(search.getState()).toMatchObject({ kindsStatus: 'ready', kinds: [person] })
    const failing = search.load()
    answers[3].reject()
    await failing
    expect(search.getState()).toMatchObject({ kindsStatus: 'failed', kinds: [] })
  })
})

describe('createReferenceSearch: searching', () => {
  it('asks once for every kind at once, and groups the answer', async () => {
    const { asked, state, group } = await setUp()
    expect(asked).toHaveLength(1)
    expect(asked[0]).toMatchObject({ query: '', kinds: ['person', 'project'], cursor: null })
    expect(asked[0].filters).toEqual({})
    expect(group('person')).toEqual({
      ...{ kind: 'person', label: 'People', shows: [NAME, EMAIL], filters: person.filters, values: {} },
      ...{ results: [], next: null, status: 'loading', stale: true, error: undefined },
    })
    await asked[0].answer([{ ...people('1', '2'), next: 'c' }])
    expect(state()).toMatchObject({ open: true, active: { kind: 'person', id: '1' }, activeId: 'reference:person:1' })
    expect(group('person')).toMatchObject({
      results: people('1', '2').results,
      next: 'c',
      status: 'ready',
      stale: false,
    })
    // A kind the answer leaves out has no results.
    expect(group('project')).toMatchObject({ results: [], next: null, status: 'ready', stale: false })
  })

  it('opens only on kinds it knows', async () => {
    const { search, asked, state, flush } = await setUp({}, false)
    search.open(['unknown'], '')
    await flush()
    expect(state().open).toBe(false)
    search.open(['unknown', 'project'], '')
    await flush()
    expect(asked.map(({ kinds }) => kinds)).toEqual([['project']])
  })

  it('waits for the typing to stop, keeping the old results but calling them stale', async () => {
    const { search, asked, group, state } = await setUp()
    await asked[0].answer([people('1')])
    search.open(['person', 'project'], 'a')
    await vi.advanceTimersByTimeAsync(DEBOUNCE - 1)
    search.open(['person', 'project'], 'an')
    expect(state().query).toBe('an')
    expect(group('person')).toMatchObject({ status: 'loading', stale: true, results: people('1').results })
    await vi.advanceTimersByTimeAsync(DEBOUNCE - 1)
    expect(asked).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(asked.slice(1).map(({ query }) => query)).toEqual(['an'])
  })

  it('takes a debounce of its own, and none with 0', async () => {
    const slow = await setUp({ debounce: 1000 })
    slow.search.open(['person', 'project'], 'a')
    await vi.advanceTimersByTimeAsync(999)
    expect(slow.asked).toHaveLength(1)
    const eager = await setUp({ debounce: 0 })
    eager.search.open(['person', 'project'], 'a')
    await eager.flush()
    expect(eager.asked).toHaveLength(2)
  })

  it('does nothing for the same query, and starts afresh on other kinds', async () => {
    const { search, asked, flush, state } = await setUp()
    await asked[0].answer([people('1')])
    const before = state()
    search.open(['person', 'project'], '')
    expect(state()).toBe(before)
    search.open(['person'], '')
    await flush()
    expect(asked[1].kinds).toEqual(['person'])
    expect(state().groups).toHaveLength(1)
    expect(state().groups[0].results).toEqual([])
  })

  it('aborts and drops an answer that comes late', async () => {
    const { search, asked, group, state } = await setUp()
    search.open(['person', 'project'], 'b')
    expect(asked[0].signal.aborted).toBe(true)
    await vi.advanceTimersByTimeAsync(DEBOUNCE)
    await asked[1].answer([people('2')])
    const before = state()
    await asked[0].answer([people('1')])
    expect(state()).toBe(before)
    expect(group('person').results).toEqual(people('2').results)
  })

  it('drops a late failure too', async () => {
    const { search, asked, state } = await setUp()
    search.open(['person', 'project'], 'b')
    const before = state()
    await asked[0].fail()
    expect(state()).toBe(before)
  })

  it('forgets everything when it closes, and stops what is under way', async () => {
    const { search, asked, state } = await setUp()
    search.close()
    expect(asked[0].signal.aborted).toBe(true)
    expect(state()).toMatchObject({ open: false, query: '', groups: [], active: null, activeId: null })
    const before = state()
    search.close()
    expect(state()).toBe(before)

    search.open(['person', 'project'], '')
    search.open(['person', 'project'], 'a')
    search.close()
    const { length } = asked
    await vi.advanceTimersByTimeAsync(DEBOUNCE)
    expect(asked).toHaveLength(length)
  })

  it('asks for nothing below the minimum, counting letters rather than spaces or halves', async () => {
    const { search, asked, group, state } = await setUp({ minLength: 2, debounce: 0 })
    expect(asked).toHaveLength(0)
    expect(group('person')).toMatchObject({ status: 'idle', stale: true })
    search.open(['person', 'project'], 'an')
    await vi.advanceTimersByTimeAsync(0)
    await asked[0].answer([{ ...people('1'), next: 'c' }])
    for (const short of ['a ', '😀']) {
      search.open(['person', 'project'], short)
      expect(group('person')).toMatchObject({ status: 'idle', stale: true, results: [], next: null })
      expect(state().active).toBeNull()
    }
    await vi.advanceTimersByTimeAsync(0)
    expect(asked).toHaveLength(1)
  })

  it('tells its listeners until they leave', async () => {
    const { search, asked } = await setUp()
    const heard = vi.fn()
    const leave = search.subscribe(heard)
    await asked[0].answer([])
    expect(heard).toHaveBeenCalledTimes(1)
    leave()
    search.close()
    expect(heard).toHaveBeenCalledTimes(1)
  })
})

describe('createReferenceSearch: pages, filters and failures', () => {
  it('adds the next page of one kind, leaving the active option alone', async () => {
    const { search, asked, group, state, flush } = await setUp()
    await asked[0].answer([{ ...people('1'), next: 'c1' }, projects('9')])
    search.activate({ kind: 'project', id: '9' })
    search.loadMore('person')
    expect(group('person')).toMatchObject({ status: 'loading', stale: false })
    expect(group('project').status).toBe('ready')
    search.loadMore('person')
    await flush()
    expect(asked).toHaveLength(2)
    expect(asked[1]).toMatchObject({ kinds: ['person'], cursor: 'c1' })
    await asked[1].answer([people('2')])
    expect(group('person')).toMatchObject({ results: people('1', '2').results, next: null, status: 'ready' })
    expect(state().active).toEqual({ kind: 'project', id: '9' })
    search.loadMore('person')
    search.loadMore('unknown')
    await flush()
    expect(asked).toHaveLength(2)
  })

  it('fails without looking empty, and retries what failed', async () => {
    const { search, asked, group, flush } = await setUp()
    const error = new Error('down')
    await asked[0].fail(error)
    expect(group('person')).toMatchObject({ status: 'failed', stale: true, error })
    search.retry('person')
    expect(group('person')).toMatchObject({ status: 'loading', error: undefined })
    expect(group('project').status).toBe('failed')
    await flush()
    expect(asked[1]).toMatchObject({ kinds: ['person'], cursor: null })
    await asked[1].answer([{ ...people('1'), next: 'c1' }])
    search.retry('person')
    search.loadMore('person')
    await flush()
    expect(asked).toHaveLength(3)
    await asked[2].fail()
    expect(group('person')).toMatchObject({ status: 'failed', stale: false, results: people('1').results, next: 'c1' })
    search.loadMore('person')
    search.retry('unknown')
    search.retry('person')
    await flush()
    expect(asked).toHaveLength(4)
    expect(asked[3].cursor).toBe('c1')
  })

  it('treats a search that throws as one that failed', async () => {
    const { group } = await setUp({
      search: () => {
        throw new Error('down')
      },
    })
    expect(group('person').status).toBe('failed')
  })

  it('searches a filtered kind alone from its first page', async () => {
    const { search, asked, group, flush } = await setUp()
    await asked[0].answer([{ ...people('1'), next: 'c1' }, projects('9')])
    search.setFilter('person', 'team', ['7'])
    expect(group('person')).toMatchObject({ values: { team: ['7'] }, status: 'loading', stale: true })
    expect(group('project')).toMatchObject({ values: {}, status: 'ready', stale: false })
    await flush()
    expect(asked[1]).toMatchObject({ kinds: ['person'], cursor: null })
    expect(asked[1].filters).toEqual({ person: { team: ['7'] } })
    await asked[1].answer([people('3')])
    expect(group('person').results).toEqual(people('3').results)

    search.setFilter('person', 'role', ['a', 'b'])
    expect(group('person').values).toEqual({ team: ['7'], role: ['a', 'b'] })
    search.setFilter('person', 'team', [])
    expect(group('person').values).toEqual({ role: ['a', 'b'] })
    search.setFilter('unknown', 'team', ['7'])
    await flush()
    expect(asked).toHaveLength(4)
    expect(asked[2].signal.aborted).toBe(true)
  })

  it('keeps the other kinds of a search one of them left', async () => {
    const { search, asked, group } = await setUp()
    search.setFilter('person', 'team', ['7'])
    expect(asked[0].signal.aborted).toBe(false)
    await asked[0].answer([people('1'), projects('9')])
    expect(group('project').results).toEqual(projects('9').results)
    expect(group('person')).toMatchObject({ results: [], status: 'loading' })
    await asked[1].answer([people('2')])
    expect(group('person').results).toEqual(people('2').results)
  })

  it('leaves a filter to the search that is about to go out', async () => {
    const { search, asked } = await setUp()
    search.open(['person', 'project'], 'a')
    search.setFilter('person', 'team', ['7'])
    await vi.advanceTimersByTimeAsync(DEBOUNCE)
    expect(asked).toHaveLength(2)
    expect(asked[1]).toMatchObject({ query: 'a', kinds: ['person', 'project'], filters: { person: { team: ['7'] } } })
    search.setFilter('person', 'team', ['8'])
    await vi.advanceTimersByTimeAsync(0)
    expect(asked).toHaveLength(3)
  })

  it('keeps a filter for later below the minimum', async () => {
    const { search, asked, group } = await setUp({ minLength: 1 })
    search.setFilter('person', 'team', ['7'])
    await vi.advanceTimersByTimeAsync(DEBOUNCE)
    expect(asked).toHaveLength(0)
    expect(group('person')).toMatchObject({ values: { team: ['7'] }, status: 'idle' })
  })
})

describe('createReferenceSearch: the active option', () => {
  it('goes round both ways, across kinds', async () => {
    const { search, asked, state } = await setUp()
    expect(search.move(1)).toBe(false)
    await asked[0].answer([people('1', '2'), projects('9')])
    const ids = [1, 1, 1, -1, -1].map((step) => {
      expect(search.move(step as 1 | -1)).toBe(true)
      return state().activeId
    })
    expect(ids).toEqual(['person:2', 'project:9', 'person:1', 'project:9', 'person:2'].map((id) => `reference:${id}`))
    expect(state().moved).toBe(true)
  })

  it('tells options of two kinds with one id apart', async () => {
    const { search, asked, state } = await setUp()
    await asked[0].answer([people('1'), projects('1')])
    search.move(1)
    expect(state().active).toEqual({ kind: 'project', id: '1' })
    search.move(1)
    expect(state().active).toEqual({ kind: 'person', id: '1' })
  })

  it('stays where the writer moved while that option is still there', async () => {
    const { search, asked, state } = await setUp({ debounce: 0 })
    await asked[0].answer([people('1', '2', '3')])
    search.open(['person', 'project'], 'a')
    search.move(1)
    await vi.advanceTimersByTimeAsync(0)
    await asked[1].answer([people('3', '2')])
    expect(state()).toMatchObject({ active: { id: '2' }, moved: true })
    expect(state().groups[0].results).toEqual(people('3', '2').results)
    search.open(['person', 'project'], 'an')
    expect(state().moved).toBe(false)
    await vi.advanceTimersByTimeAsync(0)
    await asked[2].answer([people('3', '2')])
    expect(state()).toMatchObject({ active: { id: '3' }, moved: false })
    search.setFilter('person', 'team', ['7'])
    search.move(1)
    await vi.advanceTimersByTimeAsync(0)
    await asked[3].answer([people('5')])
    expect(state()).toMatchObject({ active: { id: '5' }, moved: false })
  })

  it('has none once nothing is found', async () => {
    const { search, asked, state } = await setUp({ debounce: 0 })
    await asked[0].answer([people('1')])
    search.open(['person', 'project'], 'x')
    await vi.advanceTimersByTimeAsync(0)
    await asked[1].answer([])
    expect(state()).toMatchObject({ active: null, activeId: null })
  })

  it('follows a pointer, which is not moving with the arrows', async () => {
    const { search, asked, state } = await setUp()
    await asked[0].answer([people('1', '2')])
    search.move(1)
    const before = state()
    search.activate({ kind: 'person', id: '2' })
    search.activate({ kind: 'person', id: 'gone' })
    expect(state()).toBe(before)
    search.activate({ kind: 'person', id: '1' })
    expect(state()).toMatchObject({ active: { kind: 'person', id: '1' }, moved: false })
  })
})

const shown = (key: string, text: string, href: string | null = null) => ({ key, label: key, text, href })

describe('createReferenceSearch: choosing', () => {
  it('gives the active option with its first show', async () => {
    const { search, asked } = await setUp()
    expect(search.choose()).toBeNull()
    await asked[0].answer([people('1', '2')])
    expect(search.choose()).toEqual({ kind: 'person', id: '1', show: 'name', text: 'P1' })
    expect(search.choose({ kind: 'person', id: '2' })).toEqual({ kind: 'person', id: '2', show: 'name', text: 'P2' })
    expect(search.choose({ kind: 'person', id: '2', show: 'email' })?.show).toBe('email')
    expect(search.choose({ kind: 'person', id: 'gone' })).toBeNull()
  })

  it('gives an option found for an earlier query only when the writer chose it', async () => {
    const { search, asked } = await setUp()
    await asked[0].answer([people('1', '2')])
    search.open(['person', 'project'], 'x')
    expect(search.choose()).toBeNull()
    expect(search.choose({ kind: 'person', id: '1' })?.id).toBe('1')
    search.openShows()
    expect(search.choose()?.id).toBe('1')
    search.closeShows()
    search.move(1)
    expect(search.choose()?.id).toBe('2')
  })

  it('opens the ways to show it, fills them in, and gives the one chosen', async () => {
    const { search, asked, targets, state, flush } = await setUp()
    expect(search.openShows()).toBe(false)
    expect(search.closeShows()).toBe(false)
    await asked[0].answer([people('1')])
    expect(search.openShows()).toBe(true)
    expect(state().activeId).toBe('reference:person:1:name')
    expect(state().shows).toEqual({
      ...{ kind: 'person', id: '1', status: 'loading', active: 0 },
      items: [
        { ...NAME, text: null, href: null },
        { ...EMAIL, text: null, href: null },
      ],
    })
    search.move(1)
    expect(search.choose()).toEqual({ kind: 'person', id: '1', show: 'email', text: 'P1' })
    expect(search.openShows()).toBe(true)
    await flush()
    expect(targets.map(({ at }) => at)).toEqual([['person', '1']])
    await targets[0].answer([shown('email', 'ann@a.com', '/m'), shown('name', 'Ann')])
    expect(state().shows).toMatchObject({ status: 'ready', active: 0 })
    expect(search.choose()).toEqual({ kind: 'person', id: '1', show: 'email', text: 'ann@a.com' })
    expect(search.choose({ kind: 'person', id: '1' })).toMatchObject({ show: 'name', text: 'Ann' })
    search.move(-1)
    expect(state().shows?.active).toBe(1)
    search.move(1)
    expect(state().shows?.active).toBe(0)
    search.activate({ kind: 'person', id: '1', show: 'name' })
    expect(state().activeId).toBe('reference:person:1:name')
    search.activate({ kind: 'person', id: '1', show: 'email' })
    expect(state().shows?.active).toBe(0)
    const before = state()
    search.activate({ kind: 'person', id: '1', show: 'gone' })
    search.activate({ kind: 'person', id: '1' })
    expect(state()).toBe(before)
    expect(search.closeShows()).toBe(true)
    expect(state()).toMatchObject({ shows: null, activeId: 'reference:person:1' })
  })

  it('has nothing to open for a kind shown one way', async () => {
    const { search, asked, state } = await setUp()
    await asked[0].answer([projects('9')])
    expect(search.openShows()).toBe(false)
    expect(state().shows).toBeNull()
  })

  it('keeps the active way where the answer puts it, and goes round them all', async () => {
    const { search, asked, targets, state, flush } = await setUp()
    await asked[0].answer([people('1', '2')])
    search.openShows()
    search.move(1)
    await flush()
    await targets[0].answer([shown('nick', 'A'), shown('name', 'Ann'), shown('email', 'ann@a.com')])
    expect(state().shows?.active).toBe(2)
    expect(search.move(1)).toBe(true)
    expect(state().shows?.active).toBe(0)
    search.move(1)
    expect(state().shows?.active).toBe(1)
    expect(search.choose({ kind: 'person', id: '2' })).toMatchObject({ show: 'name', text: 'P2' })
  })

  it('starts at the first when the active way is gone, and keeps the declared ones when none came', async () => {
    const { search, asked, targets, state, flush } = await setUp()
    await asked[0].answer([people('1')])
    search.openShows()
    search.move(1)
    await flush()
    await targets[0].answer([shown('name', 'Ann'), shown('nick', 'A')])
    expect(state().shows?.active).toBe(0)
    search.closeShows()
    search.openShows()
    await flush()
    await targets[1].answer([])
    expect(state().shows).toMatchObject({ status: 'ready', items: [NAME, EMAIL] })
  })

  it('still lets one be chosen when the target failed', async () => {
    const { search, asked, targets, state, flush } = await setUp()
    await asked[0].answer([people('1')])
    search.openShows()
    await flush()
    await targets[0].fail()
    expect(state().shows?.status).toBe('failed')
    expect(search.choose()).toMatchObject({ show: 'name', text: 'P1' })
  })

  it("drops a target's answer or failure once its shows closed", async () => {
    const { search, asked, targets, state, flush } = await setUp()
    await asked[0].answer([people('1', '2')])
    const reopen = async () => {
      search.closeShows()
      search.openShows()
      await flush()
    }
    await reopen()
    await reopen()
    await reopen()
    await targets[0].answer([shown('name', 'Late')])
    await targets[1].fail()
    expect(state().shows).toMatchObject({ status: 'loading' })
    search.closeShows()
    await targets[2].answer([shown('name', 'Late')])
    expect(state().shows).toBeNull()
    await reopen()
    search.closeShows()
    await targets[3].fail()
    expect(state().shows).toBeNull()
  })

  it('closes the shows when another option becomes active or the query changes', async () => {
    const { search, asked, state } = await setUp()
    await asked[0].answer([people('1', '2')])
    search.openShows()
    search.activate({ kind: 'person', id: '2', show: 'email' })
    expect(state()).toMatchObject({ shows: null, active: { id: '2' } })
    search.openShows()
    search.setFilter('person', 'team', ['7'])
    expect(state().shows).toBeNull()
    search.openShows()
    search.open(['person', 'project'], 'a')
    expect(state().shows).toBeNull()
  })

  it('keeps the shows open through an answer that still has their option', async () => {
    const { search, asked, state, flush } = await setUp()
    await asked[0].answer([people('1', '2')])
    search.setFilter('person', 'team', ['7'])
    search.openShows()
    await flush()
    await asked[1].answer([people('2', '1')])
    expect(state()).toMatchObject({ shows: { id: '1' }, active: { id: '1' } })
    search.setFilter('person', 'team', ['8'])
    search.openShows()
    await flush()
    await asked[2].answer([people('2')])
    expect(state()).toMatchObject({ shows: null, active: { id: '2' } })
  })
})

describe('createReferenceSearch: resolve', () => {
  const target = { kind: 'person', id: '1', show: 'email' }

  it('fetches what the target shows, null when it has no such show or failed', async () => {
    const { search, targets } = await setUp()
    const answers = [search.resolve(target), search.resolve(target), search.resolve(target)]
    await targets[0].answer([shown('name', 'Ann'), shown('email', 'ann@a.com', '/m')])
    await targets[1].answer([shown('name', 'Ann')])
    await targets[2].fail()
    expect(await Promise.all(answers)).toEqual([shown('email', 'ann@a.com', '/m'), null, null])
  })

  it('uses what the open shows fetched, unless that failed or the picker closed since', async () => {
    const { search, asked, targets, flush } = await setUp()
    await asked[0].answer([people('1')])
    search.openShows()
    await flush()
    const known = search.resolve(target)
    search.resolve({ ...target, id: '2' })
    expect(targets.map(({ at }) => at[1])).toEqual(['1', '2'])
    await targets[0].answer([shown('email', 'ann@a.com')])
    expect((await known)?.text).toBe('ann@a.com')
    search.closeShows()
    search.openShows()
    await flush()
    await targets[2].fail()
    search.resolve(target)
    expect(targets).toHaveLength(4)
    search.closeShows()
    search.openShows()
    await flush()
    search.close()
    search.resolve(target)
    expect(targets).toHaveLength(6)
  })
})

describe('createReferenceSearch: answer', () => {
  it('is empty when closed', async () => {
    const { search, asked } = await setUp({ minLength: 1 }, false)
    expect(await search.answer()).toEqual([])
    expect(asked).toHaveLength(0)
  })

  it('gives what is loaded at once', async () => {
    const { search, asked } = await setUp()
    await asked[0].answer([people('1'), projects('9')])
    expect(await search.answer()).toEqual([
      { kind: 'person', id: '1', text: 'P1' },
      { kind: 'project', id: '9', text: 'J9' },
    ])
    expect(asked).toHaveLength(1)
  })

  it('sends a search still waiting, and outlives the picker', async () => {
    const { search, asked, flush, state } = await setUp()
    await asked[0].answer([people('1')])
    search.open(['person', 'project'], 'a')
    const answer = search.answer()
    await flush()
    expect(asked[1].query).toBe('a')
    search.close()
    expect(asked[1].signal.aborted).toBe(false)
    const before = state()
    await asked[1].answer([people('2')])
    expect(await answer).toEqual([{ kind: 'person', id: '2', text: 'P2' }])
    expect(state()).toBe(before)
    await vi.advanceTimersByTimeAsync(DEBOUNCE)
    expect(asked).toHaveLength(2)
  })

  it('adds a page still loading to those loaded', async () => {
    const { search, asked, flush } = await setUp()
    await asked[0].answer([{ ...people('1'), next: 'c' }])
    search.loadMore('person')
    const answer = search.answer()
    await flush()
    await asked[1].answer([people('2')])
    expect((await answer)?.map(({ id }) => id)).toEqual(['1', '2'])
  })

  it('searches below the minimum when asked', async () => {
    const { search, asked, flush } = await setUp({ minLength: 3 })
    const answer = search.answer()
    await flush()
    await asked[0].answer([people('1')])
    expect((await answer)?.map(({ id }) => id)).toEqual(['1'])
  })

  it('is null when the search failed, before or while waiting, but not when only a next page did', async () => {
    const { search, asked, flush } = await setUp()
    const waiting = search.answer()
    await asked[0].fail()
    expect(await waiting).toBeNull()
    expect(await search.answer()).toBeNull()
    search.retry('person')
    await flush()
    await asked[1].answer([{ ...people('1'), next: 'c' }])
    expect(await search.answer()).toBeNull()
    search.retry('project')
    await flush()
    await asked[2].answer([])
    search.loadMore('person')
    await flush()
    await asked[3].fail()
    expect(await search.answer()).toEqual([{ kind: 'person', id: '1', text: 'P1' }])
  })
})

describe('createReferenceSearch: the open filters', () => {
  const choices = [
    { value: 'a', label: 'A' },
    { value: 'b', label: 'B' },
  ]
  const filtered: ReferenceKind = {
    ...person,
    filters: [
      { name: 'team', label: 'Team', type: 'choice', multiple: true, choices },
      { name: 'active', label: 'Active', type: 'boolean', multiple: false, choices: null },
      { name: 'office', label: 'Office', type: 'choice', multiple: false, choices: null },
      { name: 'city', label: 'City', type: 'text', multiple: false, choices: null },
      { name: 'old', label: 'Old' },
    ],
  }
  const single: ReferenceKind = {
    ...project,
    filters: [{ name: 'team', label: 'Team', type: 'choice', multiple: false, choices }],
  }
  const start = async (options: Partial<ReferenceSearchOptions> = {}, kinds = [filtered, single]) =>
    setUp({ kinds: async () => kinds, ...options })
  const item = (kind: string, name: string, value: string | null, label: string | null = null) => ({
    ...{ kind, name, value, label },
  })

  it('lists every value of every filter, and an input only where the app has one', async () => {
    const { search, state } = await start()
    expect(search.openFilters()).toBe(true)
    const items = [
      item('person', 'team', 'a', 'A'),
      item('person', 'team', 'b', 'B'),
      item('person', 'active', 'true'),
      item('person', 'active', 'false'),
      item('person', 'city', null),
      item('person', 'old', null),
      item('project', 'team', 'a', 'A'),
      item('project', 'team', 'b', 'B'),
    ]
    expect(state().filters).toEqual({ active: 0, items })
    const named = await start({ filterInputs: { person: ['office'], other: ['x'] } })
    named.search.openFilters()
    const inputs = named.state().filters!.items.filter(({ value }) => value === null)
    expect(inputs.map(({ name }) => name)).toEqual(['office', 'city', 'old'])
  })

  it('opens nothing without filters, and closes only what is open', async () => {
    const { search, state } = await start({}, [{ ...person, filters: [] }, project])
    expect(search.openFilters()).toBe(false)
    expect(state().filters).toBeNull()
    expect(search.closeFilters()).toBe(false)
    expect(search.moveFilter(1)).toBe(false)
    expect(search.toggleFilter()).toBeNull()
  })

  it('moves through the values, and from filter to filter, round at either end', async () => {
    const { search, state, asked } = await start()
    await asked[0].answer([people('1', '2')])
    search.openFilters()
    const at = () => state().filters!.active
    expect(search.move(-1)).toBe(true)
    expect(at()).toBe(7)
    search.move(1)
    search.move(1)
    expect(at()).toBe(1)
    // Opening them again leaves the place.
    expect(search.openFilters()).toBe(true)
    expect(at()).toBe(1)
    const seen = [1, 1, 1, 1, 1, -1, -1, -1, -1, -1].map((step) => {
      expect(search.moveFilter(step as 1 | -1)).toBe(true)
      return at()
    })
    expect(seen).toEqual([2, 4, 5, 6, 0, 6, 5, 4, 2, 0])
    expect(state().active).toEqual({ kind: 'person', id: '1' })
  })

  it('names the active value while open, and the active option after', async () => {
    const { search, state, asked } = await start()
    await asked[0].answer([people('1')])
    search.openFilters()
    expect(state().activeId).toBe('reference-filter:person:team:a')
    expect(referenceFilterId({ kind: 'person', name: 'a b', value: null })).toBe('reference-filter:person:a%20b')
    expect(search.closeFilters()).toBe(true)
    expect(state().activeId).toBe('reference:person:1')
  })

  it('turns values on and off, several where the filter takes several, and stays open', async () => {
    const { search, state, group, asked } = await start()
    search.openFilters()
    expect(search.toggleFilter()).toMatchObject({ kind: 'person', name: 'team', value: 'a' })
    search.toggleFilter({ kind: 'person', name: 'team', value: 'b' })
    expect(group('person').values).toEqual({ team: ['a', 'b'] })
    expect(asked[asked.length - 1].filters).toEqual({ person: { team: ['a', 'b'] } })
    search.toggleFilter()
    expect(group('person').values).toEqual({ team: ['b'] })
    for (const value of ['a', 'b']) search.toggleFilter({ kind: 'project', name: 'team', value })
    expect(group('project').values).toEqual({ team: ['b'] })
    search.toggleFilter({ kind: 'project', name: 'team', value: 'b' })
    expect(group('project').values).toEqual({})
    expect(state().filters?.active).toBe(0)
  })

  it('leaves a filter with an input to the app, and one it has not got alone', async () => {
    const { search, asked } = await start()
    const city = { kind: 'person', name: 'city', value: null }
    expect(search.toggleFilter(city)).toBe(city)
    expect(search.toggleFilter({ kind: 'person', name: 'nope', value: 'a' })).toBeNull()
    expect(search.toggleFilter({ kind: 'nope', name: 'team', value: 'a' })).toBeNull()
    expect(asked).toHaveLength(1)
  })

  it('closes on typing and keeps the values', async () => {
    const { search, state, group } = await start()
    search.openFilters()
    search.toggleFilter()
    search.open(['person', 'project'], 'x')
    expect(state().filters).toBeNull()
    expect(group('person').values).toEqual({ team: ['a'] })
    search.openFilters()
    search.close()
    expect(state().filters).toBeNull()
  })

  it('takes the place of the open shows, and they of it', async () => {
    const { search, state, asked } = await start()
    await asked[0].answer([people('1')])
    search.openShows()
    search.openFilters()
    expect(state()).toMatchObject({ shows: null, filters: { active: 0 } })
    search.openShows()
    expect(state()).toMatchObject({ shows: { id: '1' }, filters: null })
  })
})

describe('createReferenceSearch: typed texts', () => {
  const found = (text: string, more: object = {}) => ({
    ...{ text, kind: 'person', id: text, show: 'name', shown: { text, href: null } },
    ...more,
  })
  const { signal } = new AbortController()

  it('asks in parts of the limit, and gives what the parts that answered found', async () => {
    const typed = vi.fn(async (texts: string[]) => {
      if (texts.includes('c')) throw new Error('down')
      return { matches: texts.map((text) => found(text)) }
    })
    const { search } = await setUp({ typed, typedLimit: 2 }, false)
    expect(await search.findTyped!(['a', 'b', 'c', 'd', 'e'], signal)).toEqual([found('a'), found('b'), found('e')])
    expect(typed.mock.calls).toEqual([
      [['a', 'b'], signal],
      [['c', 'd'], signal],
      [['e'], signal],
    ])
  })

  it('sends at most 100 at once unless told otherwise', async () => {
    const typed = vi.fn(async () => ({ matches: [] }))
    const { search } = await setUp({ typed }, false)
    await search.findTyped!(
      Array.from({ length: 101 }, (_, at) => `${at}`),
      signal
    )
    expect(typed.mock.calls.map(([texts]: unknown[]) => (texts as string[]).length)).toEqual([100, 1])
  })

  it('drops a kind not offered here, and one with no way to show it', async () => {
    const typed = async () => ({ matches: [found('a', { kind: 'project' }), found('b', { show: null }), found('c')] })
    const { search } = await setUp({ typed, only: ['person'] }, false)
    expect(await search.findTyped!(['a', 'b', 'c'], signal)).toEqual([found('c')])
  })
})
