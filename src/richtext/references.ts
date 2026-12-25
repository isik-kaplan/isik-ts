// References in isik's rich text: the shapes its endpoints speak, how one reads, and the search behind a
// picker. No Tiptap, React or DOM, so mobile shows references with this alone; the editor's half is
// `@isikk/core/richtext/tiptap` (the node) and `@isikk/core/richtext/picker` (typing one).

/** What a reference points at, and which of its kind's ways to show it. */
export interface ReferenceTarget {
  kind: string
  id: string
  show: string
}

/** A `reference` node's attrs, all four always written. `text` is the last known text. */
export interface ReferenceAttrs extends ReferenceTarget {
  text: string
}

/** One of the `references` isik sends beside a document: what the reader sees and where it leads. */
export interface ResolvedReference extends ReferenceAttrs {
  href: string | null
  /** The reader may not see the target: `text` is what to show instead, and `href` is null. */
  hidden: boolean
}

/** How a kind is typed: a literal opening, and the closing that takes an exact match, if it has one. */
export interface ReferenceMention {
  opens: string
  closes: string | null
}

/** One way to show a kind. A kind's first is its default. */
export interface ReferenceShow {
  key: string
  label: string
}

/** A filter a search may pass for a kind. The app draws its control. An older isik sends only the name and label: a text filter. */
export interface ReferenceFilter {
  name: string
  label: string
  type?: 'choice' | 'boolean' | 'text'
  /** It takes several values at once. */
  multiple?: boolean
  choices?: Array<{ value: string; label: string }> | null
}

/** A kind the writer may refer to, as the kinds endpoint gives it. */
export interface ReferenceKind {
  kind: string
  label: string
  mentions: ReferenceMention[]
  shows: ReferenceShow[]
  filters: ReferenceFilter[]
  /** Texts that become a reference of this kind once typed whole, as patterns for the `u` flag. */
  typed?: Array<{ pattern: string }>
}

/** One search result. */
export interface ReferenceOption {
  id: string
  text: string
  hint?: string
}

/** A kind's results in the search endpoint's answer. */
export interface ReferenceGroup {
  kind: string
  label: string
  shows: ReferenceShow[]
  results: ReferenceOption[]
  next: string | null
}

/** One target shown one way, as the one-target endpoint gives it. */
export interface ReferenceShown extends ReferenceShow {
  text: string
  href: string | null
}

/** What a typed text refers to. `show` is null for a kind that can't be put in a document. */
export interface ReferenceTypedMatch {
  /** The text as it was asked for. */
  text: string
  kind: string
  id: string
  show: string | null
  shown: { text: string; href: string | null }
}

/** One item of the 400 a refused save answers on the field. Only `nothing_to_freeze` has `show`. */
export interface ReferenceRefusal {
  message: string
  code: 'reference_not_found' | 'unknown_kind' | 'unknown_show' | 'nothing_to_freeze'
  kind: string
  id: string
  show?: string
}

/** The resolved entry for a node's attrs, by kind, id and show. */
export function findReference(
  references: readonly ResolvedReference[],
  { kind, id, show }: ReferenceTarget
): ResolvedReference | undefined {
  return references.find((each) => each.kind === kind && each.id === id && each.show === show)
}

/**
 * `href` when it is safe to link to, else null: an http(s) address as it is, or a path of the site, after
 * `baseUrl` when given (an app outside the site needs one). `//host`, `/\host` and anything holding a
 * control character are refused, as a browser would read them as another address.
 */
export function referenceHref(href: string | null, baseUrl = ''): string | null {
  // No address reads as "null", which isn't one either.
  const address = String(href)
  if (/\p{Cc}/u.test(address)) return null
  if (/^https?:\/\//i.test(address)) return address
  return /^\/(?![/\\])/.test(address) ? baseUrl.replace(/\/+$/, '') + address : null
}

/** How a reference reads: the resolved text and a safe address, else the node's own text and no address. */
export function displayReference(
  attrs: ReferenceAttrs,
  references: readonly ResolvedReference[],
  { baseUrl }: { baseUrl?: string } = {}
): { text: string; href: string | null } {
  const found = findReference(references, attrs)
  if (!found) return { text: attrs.text, href: null }
  return { text: found.text, href: found.hidden ? null : referenceHref(found.href, baseUrl) }
}

/** An option's id for the DOM, as `aria-activedescendant` names it. With `show`, that of one way to show it. */
export function referenceOptionId(kind: string, id: string, show?: string): string {
  return ['reference', kind, id, ...(show === undefined ? [] : [show])].map(encodeURIComponent).join(':')
}

/** A filter value's id for the DOM, as `aria-activedescendant` names it. */
export function referenceFilterId({ kind, name, value }: Omit<ReferenceFilterItem, 'label'>): string {
  return ['reference-filter', kind, name, ...(value === null ? [] : [value])].map(encodeURIComponent).join(':')
}

/** What the app's `search` is asked for. */
export interface ReferenceSearchRequest {
  query: string
  kinds: string[]
  /** The page to fetch. With one, `kinds` holds exactly one kind. */
  cursor: string | null
  /** Filter values by kind and name: `<kind>.<name>=value` in isik's address. */
  filters: Record<string, Record<string, string[]>>
  signal: AbortSignal
}

export interface ReferenceSearchOptions {
  /** `GET references/?field=`. */
  kinds: () => Promise<ReferenceKind[]>
  /** `GET references/search/?field=`. */
  search: (request: ReferenceSearchRequest) => Promise<{ groups: ReferenceGroup[] }>
  /** `GET references/<kind>/<id>/?field=`. */
  target: (kind: string, id: string) => Promise<{ shows: ReferenceShown[] }>
  /** `POST references/typed/?field=`. Without it no typed text becomes a reference. */
  typed?: (texts: string[], signal: AbortSignal) => Promise<{ matches: ReferenceTypedMatch[] }>
  /** The most texts one `typed` request may hold: the project's `typed_limit`. 100 by default. */
  typedLimit?: number
  /** Filters isik sends no choices for that the app has an input for, by kind. Text filters need no naming. */
  filterInputs?: Record<string, readonly string[]>
  /** Only these kinds of the field's. */
  only?: readonly string[]
  /** How a kind is typed here, by kind, in place of what the server declares. */
  mentions?: Record<string, ReferenceMention[]>
  /** Milliseconds without typing before a changed query is searched. The first search doesn't wait. */
  debounce?: number
  /** Letters needed before anything is searched. */
  minLength?: number
}

/** A kind in the open picker. It has more to load while `next` isn't null. */
export interface ReferenceGroupState extends ReferenceGroup {
  filters: ReferenceFilter[]
  /** The filter values set, by name. */
  values: Record<string, string[]>
  /** `idle` below `minLength`. `failed` can be retried, and isn't the same as having no results. */
  status: 'idle' | 'loading' | 'ready' | 'failed'
  /** `results` don't answer the current query and filters: those are loading, failed, or not asked for. */
  stale: boolean
  error: unknown
}

/** The ways to show the active option. `text` and `href` are null until the target answers. */
export interface ReferenceShowsState {
  kind: string
  id: string
  status: 'loading' | 'ready' | 'failed'
  items: Array<ReferenceShow & { text: string | null; href: string | null }>
  active: number
}

/** One value of a filter, to turn on or off with the keys. */
export interface ReferenceFilterItem {
  kind: string
  name: string
  /** `'true'` or `'false'` for a boolean. Null for a filter the app has an input of its own for. */
  value: string | null
  /** Null where isik names none: a boolean's values, and a filter with an input. */
  label: string | null
}

/** The open list of filters: every value of every filter of the kinds asked for, without those the app can't set. */
export interface ReferenceFiltersState {
  items: ReferenceFilterItem[]
  active: number
}

export interface ReferenceSearchState {
  kinds: ReferenceKind[]
  kindsStatus: 'idle' | 'loading' | 'ready' | 'failed'
  open: boolean
  query: string
  groups: ReferenceGroupState[]
  active: { kind: string; id: string } | null
  /** `referenceOptionId` of the active option or way to show it, or `referenceFilterId` while the filters are open. */
  activeId: string | null
  /** The writer moved to the active option with the arrows. */
  moved: boolean
  shows: ReferenceShowsState | null
  filters: ReferenceFiltersState | null
}

/** A result with its kind. */
export interface ReferenceChoice extends ReferenceOption {
  kind: string
}

export interface ReferenceSearch {
  /** The same object until something changes, so it suits `useSyncExternalStore`. */
  getState: () => ReferenceSearchState
  subscribe: (listener: () => void) => () => void
  /** Fetches the kinds, dropping those it had. Call it again when it failed, or when the account changed. */
  load: () => Promise<void>
  /** Opens on `kinds`, or takes a new query for the same ones. */
  open: (kinds: readonly string[], query: string) => void
  close: () => void
  /** Sets a kind's filter, none with `[]`, and searches that kind from its first page. */
  setFilter: (kind: string, name: string, values: string[]) => void
  loadMore: (kind: string) => void
  /** Fetches again what failed: the first page or the next one. */
  retry: (kind: string) => void
  /** Opens the filters. False when the kinds asked for have none. */
  openFilters: () => boolean
  closeFilters: () => boolean
  /** Moves to the previous or next filter in the open list, round at either end. */
  moveFilter: (step: 1 | -1) => boolean
  /**
   * Turns a filter's value on or off, by default the active one, and gives its item. One without a value
   * changes nothing: the app's input for it takes over. Null when there's no such filter.
   */
  toggleFilter: (target?: Omit<ReferenceFilterItem, 'label'>) => Omit<ReferenceFilterItem, 'label'> | null
  /** Moves through the options, the open shows or the open filters, round at either end. False with none to move through. */
  move: (step: 1 | -1) => boolean
  /** Makes an option active, as a pointer over it does; with `show`, that one of the open shows. */
  activate: (target: { kind: string; id: string; show?: string }) => void
  /** Opens the ways to show the active option. False when its kind has only one. */
  openShows: () => boolean
  closeShows: () => boolean
  /**
   * The attrs to insert: those of the active option, or of `target`. Null when there's none, or when it
   * was found for an earlier query and the writer didn't move to it.
   */
  choose: (target?: { kind: string; id: string; show?: string }) => ReferenceAttrs | null
  /** What a target shows and where it leads; null when that can't be fetched. */
  resolve: (target: ReferenceTarget) => Promise<ReferenceShown | null>
  /** Every result loaded for the current query once it has answered, or null when it failed. */
  answer: () => Promise<ReferenceChoice[] | null>
  /** What typed texts refer to, without those that can't be put in here or whose request failed. */
  findTyped: ((texts: string[], signal: AbortSignal) => Promise<TypedReference[]>) | null
}

/** A match that can be put in a document. */
export type TypedReference = ReferenceTypedMatch & { show: string }

interface Run {
  abort: AbortController
  /** Someone waits for the answer, so it runs on when the picker closes or the query changes. */
  kept: boolean
  promise: Promise<ReferenceGroup[] | null>
}

// A throw counts as a failed answer.
const attempt = <T>(call: () => Promise<T>) => new Promise<T>((resolve) => resolve(call()))

const CLOSED = { open: false, query: '', groups: [], active: null, moved: false, shows: null, filters: null }

/** The search behind a picker: one for each editor. Nothing is fetched before `load` or `open`. */
export function createReferenceSearch(options: ReferenceSearchOptions): ReferenceSearch {
  const { debounce = 200, minLength = 0, typedLimit = 100 } = options
  let state: ReferenceSearchState = { kinds: [], kindsStatus: 'idle', activeId: null, ...CLOSED }
  const listeners = new Set<() => void>()
  // The run each kind waits for. An answer from any other is late, and dropped.
  const waiting = new Map<string, Run>()
  let timer: ReturnType<typeof setTimeout> | undefined
  let loading: object | undefined
  let showing: { kind: string; id: string; promise: Promise<{ shows: ReferenceShown[] }> } | undefined

  const set = (patch: Partial<ReferenceSearchState>) => {
    const next = { ...state, ...patch }
    const { active, shows, filters } = next
    next.activeId = filters
      ? referenceFilterId(filters.items[filters.active])
      : active && referenceOptionId(active.kind, active.id, shows?.items[shows.active].key)
    state = next
    listeners.forEach((listener) => listener())
  }

  const group = (kind: string) => state.groups.find((each) => each.kind === kind)
  const withGroups = (kinds: readonly string[], patch: (each: ReferenceGroupState) => Partial<ReferenceGroupState>) =>
    state.groups.map((each) => (kinds.includes(each.kind) ? { ...each, ...patch(each) } : each))
  const filterItems = ({ kind, filters }: ReferenceGroupState): ReferenceFilterItem[] =>
    filters.flatMap(({ name, type = 'text', choices }) => {
      const hasInput = type === 'text' || options.filterInputs?.[kind]?.includes(name)
      const values = type === 'boolean' ? ['true', 'false'].map((value) => ({ value, label: null })) : choices
      return (values ?? (hasInput ? [{ value: null, label: null }] : [])).map((each) => ({ kind, name, ...each }))
    })
  const choices = (groups = state.groups) =>
    groups.flatMap(({ kind, results }) => results.map((result) => ({ ...result, kind })))
  const isAt = (at: { kind: string; id: string } | null) => (each: { kind: string; id: string }) =>
    each.kind === at?.kind && each.id === at.id

  const drop = (kinds: Iterable<string>) => {
    for (const kind of [...kinds]) {
      const run = waiting.get(kind)
      waiting.delete(kind)
      if (run && !run.kept && ![...waiting.values()].includes(run)) run.abort.abort()
    }
  }

  const stopTimer = () => {
    clearTimeout(timer)
    timer = undefined
  }

  const settle = (kinds: string[], cursor: string | null, patch: (each: ReferenceGroupState) => object) => {
    const groups = withGroups(kinds, patch)
    // A next page leaves the active option where it is.
    if (cursor !== null) return set({ groups })
    const found = choices(groups)
    const stays = found.some(isAt(state.active))
    const first = found.length > 0 ? { kind: found[0].kind, id: found[0].id } : null
    if (stays && (state.moved || state.shows)) set({ groups })
    else set({ groups, active: first, moved: false, shows: null })
  }

  const fetchPage = (kinds: string[], cursor: string | null) => {
    drop(kinds)
    const abort = new AbortController()
    const filters = Object.fromEntries(
      kinds.map((kind) => [kind, group(kind)!.values] as const).filter(([, values]) => Object.keys(values).length > 0)
    )
    const request = { query: state.query, kinds, cursor, filters, signal: abort.signal }
    const run: Run = { abort, kept: false, promise: Promise.resolve(null) }
    const mine = () => {
      const own = kinds.filter((kind) => waiting.get(kind) === run)
      own.forEach((kind) => waiting.delete(kind))
      return own
    }
    run.promise = attempt(() => options.search(request)).then(
      ({ groups }) => {
        const own = mine()
        if (own.length === 0) return groups
        settle(own, cursor, (each) => {
          const { results = [], next = null } = groups.find(({ kind }) => kind === each.kind) ?? {}
          const all = cursor === null ? results : [...each.results, ...results]
          return { results: all, next, status: 'ready', stale: false }
        })
        return groups
      },
      (error: unknown) => {
        const own = mine()
        if (own.length > 0) set({ groups: withGroups(own, () => ({ status: 'failed', error })) })
        return null
      }
    )
    kinds.forEach((kind) => waiting.set(kind, run))
    set({ groups: withGroups(kinds, () => ({ status: 'loading', error: undefined })) })
  }

  const fetchFirst = () => {
    stopTimer()
    fetchPage(
      state.groups.map(({ kind }) => kind),
      null
    )
  }

  const isShort = (query: string) => [...query.trim()].length < minLength

  type Asked = Omit<ReferenceGroupState, 'status' | 'stale' | 'error'>

  const ask = (query: string, asked: Asked[], later: boolean) => {
    stopTimer()
    drop(waiting.keys())
    const short = isShort(query)
    const groups = asked.map((each) => ({
      ...each,
      ...(short ? { results: [], next: null } : {}),
      status: short ? ('idle' as const) : ('loading' as const),
      stale: true,
      error: undefined,
    }))
    set({ open: true, query, groups, shows: null, filters: null, moved: false, ...(short ? { active: null } : {}) })
    if (short) return
    if (later) timer = setTimeout(fetchFirst, debounce)
    else fetchFirst()
  }

  const search: ReferenceSearch = {
    getState: () => state,

    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },

    async load() {
      const mine = (loading = {})
      set({ kinds: [], kindsStatus: 'loading' })
      try {
        const kinds = await options.kinds()
        if (loading !== mine) return
        set({
          kindsStatus: 'ready',
          kinds: kinds
            .filter(({ kind }) => options.only?.includes(kind) ?? true)
            .map((each) => ({ ...each, mentions: options.mentions?.[each.kind] ?? each.mentions })),
        })
      } catch {
        if (loading === mine) set({ kindsStatus: 'failed' })
      }
    },

    open(names, query) {
      const same = state.open && names.join('\n') === state.groups.map(({ kind }) => kind).join('\n')
      if (same) {
        if (query !== state.query) ask(query, state.groups, true)
        return
      }
      search.close()
      const groups = state.kinds
        .filter(({ kind }) => names.includes(kind))
        .map(({ kind, label, shows, filters }) => ({
          ...{ kind, label, shows, filters, values: {}, results: [], next: null },
        }))
      if (groups.length > 0) ask(query, groups, false)
    },

    close() {
      stopTimer()
      drop(waiting.keys())
      showing = undefined
      if (state.open) set(CLOSED)
    },

    setFilter(kind, name, values) {
      set({
        shows: null,
        groups: withGroups([kind], (each) => {
          const { [name]: _, ...others } = each.values
          return { stale: true, values: values.length > 0 ? { ...others, [name]: values } : others }
        }),
      })
      // A search still waiting for the typing to stop will send it.
      if (group(kind) && timer === undefined && !isShort(state.query)) fetchPage([kind], null)
    },

    loadMore(kind) {
      const at = group(kind)
      if (at?.status === 'ready' && at.next !== null) fetchPage([kind], at.next)
    },

    retry(kind) {
      const at = group(kind)
      if (at?.status === 'failed') fetchPage([kind], at.stale ? null : at.next)
    },

    openFilters() {
      const items = state.groups.flatMap(filterItems)
      if (items.length > 0 && !state.filters) set({ shows: null, filters: { items, active: 0 } })
      return items.length > 0
    },

    closeFilters() {
      if (!state.filters) return false
      set({ filters: null })
      return true
    },

    moveFilter(step) {
      if (!state.filters) return false
      const { items, active } = state.filters
      const starts = items.flatMap(({ kind, name }, at) =>
        items[at - 1]?.kind === kind && items[at - 1].name === name ? [] : [at]
      )
      const now = starts.filter((at) => at <= active).length - 1
      set({ filters: { items, active: starts[(now + step + starts.length) % starts.length] } })
      return true
    },

    toggleFilter(target) {
      const item = target ?? state.filters?.items[state.filters.active]
      if (!item) return null
      const { kind, name, value } = item
      const filter = group(kind)?.filters.find((each) => each.name === name)
      if (!filter) return null
      if (value === null) return item
      const on = group(kind)!.values[name] ?? []
      const others = filter.multiple ? on.filter((each) => each !== value) : []
      search.setFilter(kind, name, on.includes(value) ? others : [...others, value])
      return item
    },

    move(step) {
      const { shows, filters } = state
      if (filters) {
        const { length } = filters.items
        set({ filters: { ...filters, active: (filters.active + step + length) % length } })
        return true
      }
      if (shows) {
        const { length } = shows.items
        set({ shows: { ...shows, active: (shows.active + step + length) % length } })
        return true
      }
      const all = choices()
      if (all.length === 0) return false
      const { kind, id } = all[(all.findIndex(isAt(state.active)) + step + all.length) % all.length]
      set({ active: { kind, id }, moved: true })
      return true
    },

    activate({ kind, id, show }) {
      const { shows, active } = state
      if (shows && isAt(shows)({ kind, id })) {
        const at = shows.items.findIndex(({ key }) => key === show)
        if (at >= 0) set({ shows: { ...shows, active: at } })
      } else if (!isAt(active)({ kind, id }) && choices().some(isAt({ kind, id }))) {
        set({ active: { kind, id }, moved: false, shows: null })
      }
    },

    openShows() {
      const { active } = state
      if (!active || state.shows) return state.shows !== null
      const declared = group(active.kind)!.shows
      if (declared.length < 2) return false
      const items = declared.map((show) => ({ ...show, text: null, href: null }))
      set({ filters: null, shows: { ...active, status: 'loading', items, active: 0 } })
      const promise = attempt(() => options.target(active.kind, active.id))
      const mine = (showing = { ...active, promise })
      const isMine = () => showing === mine && isAt(state.shows)(active)
      promise.then(
        (answer) => {
          if (!isMine()) return
          const { items, active: at } = state.shows!
          const same = answer.shows.findIndex(({ key }) => key === items[at].key)
          // A target with nothing to show keeps the ways its kind declares.
          const now = answer.shows.length > 0 ? answer.shows : items
          set({ shows: { ...active, status: 'ready', items: now, active: Math.max(same, 0) } })
        },
        () => {
          if (!isMine()) return
          showing = undefined
          set({ shows: { ...state.shows!, status: 'failed' } })
        }
      )
      return true
    },

    closeShows() {
      if (!state.shows) return false
      set({ shows: null })
      return true
    },

    choose(target) {
      const { active, shows, moved } = state
      const at = target ?? active
      const option = choices().find(isAt(at))
      if (!at || !option) return null
      const { kind, shows: declared, stale } = group(at.kind)!
      if (!target && stale && !moved && !shows) return null
      const open = shows && isAt(shows)(at) ? shows : null
      const show = target ? (target.show ?? declared[0].key) : (open?.items[open.active].key ?? declared[0].key)
      const shown = open?.items.find(({ key }) => key === show)
      return { kind, id: option.id, show, text: shown?.text ?? option.text }
    },

    async resolve({ kind, id, show }) {
      try {
        const known = showing && isAt(showing)({ kind, id }) ? showing.promise : options.target(kind, id)
        const { shows } = await known
        return shows.find(({ key }) => key === show) ?? null
      } catch {
        return null
      }
    },

    async answer() {
      if (timer !== undefined || state.groups[0]?.status === 'idle') fetchFirst()
      const runs = [...new Set(waiting.values())]
      runs.forEach((run) => (run.kept = true))
      const failed = state.groups.some(({ status, stale }) => status === 'failed' && stale)
      const loaded = choices(state.groups.filter(({ stale }) => !stale))
      const answers = await Promise.all(runs.map(({ promise }) => promise))
      if (failed || answers.includes(null)) return null
      return [
        ...loaded,
        ...answers.flatMap((groups) =>
          groups!.flatMap(({ kind, results }) => results.map((result) => ({ ...result, kind })))
        ),
      ]
    },

    findTyped:
      options.typed === undefined
        ? null
        : async (texts, signal) => {
            const parts = Array.from({ length: Math.ceil(texts.length / typedLimit) }, (_, at) =>
              texts.slice(at * typedLimit, (at + 1) * typedLimit)
            )
            const fits = (match: ReferenceTypedMatch): match is TypedReference =>
              match.show !== null && state.kinds.some(({ kind }) => kind === match.kind)
            const answers = parts.map((part) =>
              attempt(() => options.typed!(part, signal)).then(
                ({ matches }) => matches.filter(fits),
                () => []
              )
            )
            return (await Promise.all(answers)).flat()
          },
  }
  return search
}
