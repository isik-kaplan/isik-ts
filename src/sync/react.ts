import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'

import type { PageQuery, PendingCounts, SyncEngine, SyncEvent, SyncProgress, SyncStatus } from './engine'
import type { DeadLetter, Entry } from './outbox'

// The engine reaches components through these. Each takes the engine as its first argument: there is
// no provider, so where the engine lives - module scope, a context of the app's own - is the app's call.
//
// Each is generic over the engine it is given, asking only for the members it calls - none of which
// depend on the tables - so an engine opened as `openSyncEngine<Tables>`, or an app's own type around
// one, keeps its types. Each takes `null` for an engine still opening: a hook cannot be called
// conditionally, so a screen reading the engine from a context would otherwise split into a loading
// wrapper and a body.

type Watched = Pick<SyncEngine, 'subscribe'>
type Writes = Pick<SyncEngine, 'create' | 'update' | 'remove' | 'upsert'>
type Writing = { [K in keyof Writes]: unknown }
type Queueing = { [K in 'queueUpdate' | 'withQueued']: unknown }
type Queue = Pick<
  SyncEngine,
  | 'subscribe'
  | 'pendingCounts'
  | 'pendingEntries'
  | 'deadLetters'
  | 'takeTheirs'
  | 'keepMine'
  | 'discardPending'
  | 'retryDead'
  | 'discardDead'
  | 'exportDead'
>
type Status = Pick<SyncEngine, 'subscribeStatus' | 'status'>
type Progress = Pick<SyncEngine, 'subscribeProgress' | 'progress'>

/** A write through `useSyncedWrite`, or an action of `usePendingWrites`, while the engine is `null`. */
export class EngineNotOpenError extends Error {
  constructor() {
    super('sync: the engine is not open yet')
    this.name = 'EngineNotOpenError'
  }
}

const notOpen = () => Promise.reject(new EngineNotOpenError())
const LOADING = { status: 'loading', loading: true, data: undefined, error: undefined } as const

/**
 * A live query's state, told apart by `status`: `'loading'` until the first read answers, `'ready'`
 * with `data`, or `'failed'` with the `error` and whatever `data` the last good read gave. A rerun
 * keeps the state it had until it answers, so a screen never flickers back to loading.
 */
export type LiveQuery<R> =
  | { status: 'loading'; loading: true; data: undefined; error: undefined }
  | { status: 'ready'; loading: false; data: R; error: undefined }
  | { status: 'failed'; loading: false; data: R | undefined; error: unknown }

/**
 * Runs `read` against the local store, and again whenever a model it names changes - from this tab, from
 * another, or from a pull. `models` limits which changes rerun it; by default, any. While `engine` is
 * `null` it is `loading`, and `read` is not called.
 *
 *     const { data: tasks } = useLiveQuery(engine, (e) => e.query('tasks', { index: ['project'], equals: [id] }), [id])
 */
export function useLiveQuery<E extends Watched, R>(
  engine: E | null,
  read: (engine: E) => Promise<R>,
  deps: readonly unknown[],
  options: { models?: readonly string[] } = {}
): LiveQuery<R> {
  const [state, setState] = useState<LiveQuery<R>>(LOADING)
  const readRef = useRef(read)
  readRef.current = read
  const models = options.models?.join('\u0001')

  useEffect(() => {
    if (engine === null) {
      // An engine closed for another - a logout - shows nothing of the old one meanwhile.
      setState(LOADING)
      return
    }
    // Only the latest read of a live effect may land: an older one, or one after cleanup, is stale.
    let latest: object | null = null
    const run = () => {
      const mine = {}
      latest = mine
      readRef.current(engine).then(
        (data) => {
          if (mine === latest) setState({ status: 'ready', loading: false, data, error: undefined })
        },
        (error: unknown) => {
          if (mine === latest)
            setState((previous) => ({ status: 'failed', loading: false, data: previous.data, error }))
        }
      )
    }
    run()
    const watched = models === undefined ? undefined : new Set(models.split('\u0001'))
    const unsubscribe = engine.subscribe((event: SyncEvent) => {
      if (watched === undefined || event.models.some((model) => watched.has(model))) run()
    })
    return () => {
      latest = null
      unsubscribe()
    }
  }, [engine, models, ...deps])

  return state
}

/** What `useSyncedWrite` gives: the engine's writes, typed as the engine types them. */
export type SyncedWrites<E extends Writing> = Pick<E, keyof Writing>

/**
 * The engine's writes, stable across renders. Each writes locally at once and queues for the server.
 * While `engine` is `null`, each rejects with `EngineNotOpenError`.
 */
export function useSyncedWrite<E extends Writing>(engine: E | null): SyncedWrites<E> {
  return useMemo(
    () =>
      (engine === null
        ? { create: notOpen, update: notOpen, remove: notOpen, upsert: notOpen }
        : {
            create: engine.create,
            update: engine.update,
            remove: engine.remove,
            upsert: engine.upsert,
          }) as SyncedWrites<E>,
    [engine]
  )
}

/** What `useQueuedWrite` gives: the engine's edits of rows it does not keep, typed as the engine types them. */
export type QueuedWrites<E extends Queueing> = Pick<E, keyof Queueing>

/**
 * `queueUpdate` and `withQueued`, stable across renders. While `engine` is `null`, each rejects with
 * `EngineNotOpenError`.
 */
export function useQueuedWrite<E extends Queueing>(engine: E | null): QueuedWrites<E> {
  return useMemo(
    () =>
      (engine === null
        ? { queueUpdate: notOpen, withQueued: notOpen }
        : { queueUpdate: engine.queueUpdate, withQueued: engine.withQueued }) as QueuedWrites<E>,
    [engine]
  )
}

export interface PendingWrites {
  counts: PendingCounts
  /** One page of queued writes, in queue order. */
  entries: Entry[]
  /** One page of conflicts. */
  conflicts: Entry[]
  /** One page of dead letters. */
  dead: DeadLetter[]
  loading: boolean
  takeTheirs(seq: number): Promise<void>
  keepMine(seq: number): Promise<void>
  /** Cancels a write still waiting; false when it no longer waits. */
  discardPending(seq: number): Promise<boolean>
  retryDead(seq: number): Promise<void>
  discardDead(seq: number): Promise<void>
  /** Every dead letter at once, to save before discarding. */
  exportDead(): Promise<DeadLetter[]>
}

const NO_COUNTS: PendingCounts = { pending: 0, sending: 0, conflicts: 0, dead: 0 }
const EMPTY = {
  counts: NO_COUNTS,
  entries: [] as Entry[],
  conflicts: [] as Entry[],
  dead: [] as DeadLetter[],
  loading: true,
}

/**
 * What has not reached the server: counts, and a page each of queued writes, conflicts and dead letters
 * - never all of them at once - with the actions that resolve them. While `engine` is `null` it is
 * `loading` and empty, and each action rejects with `EngineNotOpenError`.
 */
export function usePendingWrites(engine: Queue | null, page: PageQuery = {}): PendingWrites {
  const { offset, limit } = page
  const [state, setState] = useState(EMPTY)

  useEffect(() => {
    if (engine === null) {
      setState(EMPTY)
      return
    }
    let latest: object | null = null
    const load = () => {
      const mine = {}
      latest = mine
      Promise.all([
        engine.pendingCounts(),
        engine.pendingEntries({ offset, limit }),
        engine.pendingEntries({ state: 'conflict', offset, limit }),
        engine.deadLetters({ offset, limit }),
      ]).then(
        ([counts, entries, conflicts, dead]) => {
          if (mine === latest) setState({ counts, entries, conflicts, dead, loading: false })
        },
        () => undefined
      )
    }
    load()
    const unsubscribe = engine.subscribe((event) => {
      if (event.outbox) load()
    })
    return () => {
      latest = null
      unsubscribe()
    }
  }, [engine, offset, limit])

  if (engine === null) {
    return {
      ...state,
      takeTheirs: notOpen,
      keepMine: notOpen,
      discardPending: notOpen,
      retryDead: notOpen,
      discardDead: notOpen,
      exportDead: notOpen,
    }
  }
  return {
    ...state,
    takeTheirs: engine.takeTheirs,
    keepMine: engine.keepMine,
    discardPending: engine.discardPending,
    retryDead: engine.retryDead,
    discardDead: engine.discardDead,
    exportDead: engine.exportDead,
  }
}

const nothing = () => null
// Stryker disable next-line ArrowFunction: equivalent mutant - React treats an unsubscribe of undefined as none
const noChanges = () => () => undefined

/**
 * The engine's status - online, syncing, paused, the counts - re-rendering when it changes. `null` while
 * `engine` is.
 */
export function useSyncStatus(engine: Status): SyncStatus
export function useSyncStatus(engine: Status | null): SyncStatus | null
export function useSyncStatus(engine: Status | null): SyncStatus | null {
  // One getter for the client and the server render alike: the status is the engine's either way.
  const status = engine?.status ?? nothing
  return useSyncExternalStore(engine?.subscribeStatus ?? noChanges, status, status)
}

/** How far the running sync has come - whatever started it - or `null` while none runs or `engine` is `null`. */
export function useSyncProgress(engine: Progress | null): SyncProgress | null {
  const progress = engine?.progress ?? nothing
  return useSyncExternalStore(engine?.subscribeProgress ?? noChanges, progress, progress)
}
