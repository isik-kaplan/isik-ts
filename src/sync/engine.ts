import { retryAfterOf } from '../http'
import { DEFAULT_SYNC_PATH, DEFAULT_SYNC_PROTOCOL_HEADER, defaultSyncName } from '../names'
import { hasRandomValues, noRandomValues, randomUUID } from '../random'
import { AFTER_PREFIX, encodeKey } from './keys'
import type { DeadLetter, DeadReason, Entry, ServerCopy } from './outbox'
import { materialize, outcomeOf, referencesOf, rowKeyOf, selectBatch } from './outbox'
import type { Capabilities, Change, ChangesPage, PushEntry, PushResult, PushTooLarge, Row, XSync } from './protocol'
import { PROTOCOL_VERSION, resourcesOf, scopeOf } from './protocol'
import type { PushStrategy } from './push'
import { batchPush, restPush } from './push'
import type { IndexValues, Store, StoreAdapter, StoreTx, TableDef } from './store'
import { createMutex } from './store'
import { uuid7 } from './uuid'

// ------------------------------------------------------------------------------------------ storage

// Stryker disable next-line StringLiteral: a table's name is only its label
const META = 'meta'
// Stryker disable next-line StringLiteral: a table's name is only its label
const OUTBOX = 'outbox'
// Stryker disable next-line StringLiteral: a table's name is only its label
const DEAD = 'dead'
// Stryker disable next-line StringLiteral: a table's name is only its label
const STAGING = 'staging'
const tableOf = (model: string) => `r:${model}`

interface Snapshot {
  scope: string | null
  model: string | null
  /** Rows staged so far, and the server's count from `snapshot_begin`, for progress. */
  received?: number
  total?: number | null
}

/** The engine's own state, kept as one record. */
interface State {
  cursor: string | null
  /** The ETag of the last answer to `cursor`, for a 304 when nothing changed. */
  feed: { cursor: string | null; etag: string } | null
  open: Snapshot[]
  /** Models whose table must be snapshotted again, after their schema changed. */
  resnapshot: string[]
  hashes: Record<string, string>
  loading: string[]
  seq: number
}

interface RowRecord {
  server: ServerCopy | null
  local: Row | null
}

const seqKey = (seq: number) => String(seq).padStart(15, '0')
const snapshotId = (snapshot: Snapshot) => JSON.stringify([snapshot.scope, snapshot.model])
const stagingKey = (id: string, model: string, row: string) => JSON.stringify([id, model, row])

function initialState(): State {
  return {
    cursor: null,
    feed: null,
    // Stryker disable next-line ArrayDeclaration: nothing reads an open snapshot that no snapshot_begin named
    open: [],
    resnapshot: [],
    hashes: {},
    loading: [],
    seq: 0,
  }
}

// ------------------------------------------------------------------------------------------ public types

export class RowNotFoundError extends Error {
  constructor(model: string, id: string) {
    super(`sync: there is no ${model} ${id} to change`)
    this.name = 'RowNotFoundError'
  }
}

/** `discardPending` of a create that other rows' waiting writes name: `seqs` are those. */
export class DependentWritesError extends Error {
  readonly seqs: number[]
  constructor(seqs: number[]) {
    super(`sync: other queued writes need this row (${seqs.join(', ')}) - cancel them first`)
    this.name = 'DependentWritesError'
    this.seqs = seqs
  }
}

/** An `upsert` whose match names more than one local row: which to change is not the engine's to guess. */
export class AmbiguousMatchError extends Error {
  constructor(model: string, ids: string[]) {
    super(`sync: ${ids.length} ${model} rows match - ${ids.join(', ')}`)
    this.name = 'AmbiguousMatchError'
  }
}

export class RowExistsError extends Error {
  constructor(model: string, id: string) {
    super(`sync: ${model} ${id} already exists`)
    this.name = 'RowExistsError'
  }
}

export class PendingWritesError extends Error {
  readonly pending: number
  constructor(pending: number) {
    super(`sync: ${pending} write(s) have not reached the server; wiping now loses them`)
    this.name = 'PendingWritesError'
    this.pending = pending
  }
}

export class OfflineModeError extends Error {
  constructor() {
    super('sync: the engine is offline; call goOnline() first')
    this.name = 'OfflineModeError'
  }
}

/** `not_found`: a sync route answered 404 - `baseUrl` or `syncPath` names no sync routes. */
export type PausedReason = 'unauthorized' | 'unsupported' | 'precondition_required' | 'not_found'

/** `offline`: chosen with `goOffline()` - reads and writes stay local, and nothing reaches the network. */
export type SyncMode = 'online' | 'offline'

/** How far a sync has come, for a progress screen. A `null` total or remaining is one the server didn't send. */
export type SyncProgress =
  | { phase: 'push'; sent: number; total: number }
  | { phase: 'pull'; received: number; remaining: number | null }
  | { phase: 'snapshot'; scope: string | null; model: string | null; received: number; total: number | null }

export interface SyncFullyOptions {
  onProgress?: (progress: SyncProgress) => void
  /** Stops it between requests, rejecting with the signal's reason. */
  signal?: AbortSignal
}

export interface SyncFullyResult {
  conflicts: number
  dead: number
}

export interface SyncStatus {
  mode: SyncMode
  /** Whether the last request reached the server. */
  online: boolean
  syncing: boolean
  /** Why syncing has stopped until `resume()`, if it has. */
  paused: PausedReason | null
  lastSyncedAt: number | null
  /** Writes not yet settled, conflicts included. */
  pending: number
  conflicts: number
  dead: number
  /** Scopes granted whose snapshot has not finished arriving. */
  loading: string[]
  error: unknown
}

/** A query over a model's local rows: by primary key, or by one of its `x-sync` indexes. */
export interface LocalQuery {
  /** The fields of one `indexed` entry, in its order. */
  index?: readonly string[]
  /** A prefix of the index's fields: only rows whose leading fields equal these. */
  equals?: readonly unknown[]
  lower?: readonly unknown[]
  upper?: readonly unknown[]
  lowerOpen?: boolean
  upperOpen?: boolean
  offset?: number
  limit?: number
  reverse?: boolean
}

export interface PageQuery {
  offset?: number
  limit?: number
}

export interface PendingCounts {
  pending: number
  sending: number
  conflicts: number
  dead: number
}

export interface SyncEvent {
  models: string[]
  outbox: boolean
}

/** A model whose rows are not kept here, and whose edits may still be queued: see `queueUpdate`. */
export interface QueuedModel {
  /** Its REST collection, such as `/v0/users/`: an edit is a PATCH of `<path><id>/`. */
  path: string
  /** Default `'id'`. */
  primary_key?: string
  /** Fields holding a list the server gives in any order, to compare without it. */
  unordered?: readonly string[]
}

/** What a queued edit was made on. */
export interface QueuedOn {
  /** The row as the app loaded it. Only the values the edit changes are kept from it. */
  row: Row
  /** The row's etag, as loaded. */
  etag: string
  /** What to call the edit in the list of unsent writes. It is stored on the device, as the values are. */
  label?: string
}

export interface SyncEngineOptions {
  adapter: StoreAdapter
  /** Whose rows these are. Each user has a database of their own. */
  user: string
  /** The OpenAPI document whose `x-sync` extensions name the resources. Or `resources`. */
  document?: unknown
  resources?: readonly XSync[]
  /** The models that take queued edits without being synced, by name. No other is taken. */
  queued?: Readonly<Record<string, QueuedModel>>
  /**
   * The API's origin: each resource's path from the schema - `/v0/tasks/` - is resolved against it,
   * and so is `syncPath`. A prefix the schema's paths already carry does not belong here.
   */
  baseUrl: string
  /**
   * Where the server mounted its sync routes, under `baseUrl`: `capabilities`, `changes` and `push`
   * hang off it. Default `'/sync'`; a router under `v0/` is `'/v0/sync'`.
   */
  syncPath?: string
  /** The header that names the protocol version, on requests and responses. Default `'Sync-Protocol'`. */
  protocolHeader?: string
  /**
   * The local database's name, and its BroadcastChannel's and lock's. Default `sync-<user>`, escaped to
   * be safe as a file name. Two apps on one origin must give different ones. A file-backed adapter
   * names its file after it, so keep it to `A-Z a-z 0-9 . - _`.
   */
  name?: string
  /** Default: the global fetch, looked up at call time. */
  fetch?: typeof fetch
  /** How the outbox reaches the server. Default `batchPush`. */
  push?: PushStrategy
  /** The most entries one push carries; the server's own limit caps it too. Default: no limit of the client's. */
  batchSize?: number
  /** The feed's `limit`. Default: the server's. */
  pageSize?: number
  /** How long after a local write a sync starts, in ms. Unset, a write starts none. */
  debounce?: number
  /** How often to sync while in the foreground, in ms. Unset or 0, never. */
  interval?: number
  /**
   * The first and the longest wait before retrying a failed sync, in ms, doubling in between. Unset,
   * nothing retries on its own: the next trigger does. A server's `Retry-After` is honoured either way.
   */
  backoff?: { base: number; max: number }
  /**
   * Subscribes to the app coming to the foreground, returning an unsubscribe - React Native's
   * `AppState`, say. In a browser, `visibilitychange` and `online` are used without it.
   */
  foreground?: (onForeground: () => void) => () => void
  /** Default: `navigator.locks`, when there is one. `null` keeps the lock to this page. */
  locks?: LockManager | null
  /** Tell other tabs of changes. Default: when `BroadcastChannel` exists. */
  broadcast?: boolean
  /**
   * Default: a UUIDv7. Like `generateKey`'s default, it needs `crypto.getRandomValues`, which React
   * Native lacks until a polyfill - expo-crypto - is installed; without one, the engine will not open.
   */
  generateId?: () => string
  /** The `Idempotency-Key` of each write. Default: a v4 UUID. */
  generateKey?: () => string
  now?: () => number
}

// ------------------------------------------------------------------------------------------ helpers

class Fatal extends Error {}

/** The server was out of reach, or answered 429 or 5xx; `retryAfter` is its `Retry-After`, in seconds. */
export class SyncUnreachableError extends Error {
  readonly retryAfter: number | null
  constructor(cause: unknown, retryAfter: number | null = null) {
    super('sync: the server could not be reached', { cause })
    this.name = 'SyncUnreachableError'
    this.retryAfter = retryAfter
  }
}

/** Syncing stopped until `resume()`: the server refused the user, or this client's protocol. */
export class SyncPausedError extends Error {
  readonly reason: PausedReason
  constructor(reason: PausedReason, detail?: string) {
    super(detail === undefined ? `sync: paused (${reason})` : `sync: paused (${reason}): ${detail}`)
    this.name = 'SyncPausedError'
    this.reason = reason
  }
}

function notFound(url: string): SyncPausedError {
  return new SyncPausedError(
    'not_found',
    `${url} answered 404 - is the sync router mounted there? Set syncPath to where it is, and baseUrl to the API's origin`
  )
}

/** One sync's bounds and counts. */
interface Run {
  /** Whether it rejects on failure, as `syncFully` does. */
  full: boolean
  /** The last outbox entry it pushes; later writes wait for the next sync. */
  through: number
  sent: number
  received: number
  onProgress?: (progress: SyncProgress) => void
  signal?: AbortSignal
}

/** The bounds of a local query, as an adapter range. */
function boundsOf(query: LocalQuery) {
  if (query.equals !== undefined) {
    const prefix = encodeKey(query.equals)
    return { lower: prefix, upper: prefix + AFTER_PREFIX }
  }
  const bounds: { lower?: string; upper?: string; lowerOpen?: boolean; upperOpen?: boolean } = {}
  if (query.lower !== undefined) {
    const lower = encodeKey(query.lower)
    // An open lower bound is above every key extending it, too.
    bounds.lower = query.lowerOpen ? lower + AFTER_PREFIX : lower
    bounds.lowerOpen = query.lowerOpen
  }
  if (query.upper !== undefined) {
    const upper = encodeKey(query.upper)
    // A closed upper bound takes in every key extending it.
    bounds.upper = query.upperOpen ? upper : upper + AFTER_PREFIX
    bounds.upperOpen = query.upperOpen
  }
  return bounds
}

// ------------------------------------------------------------------------------------------ the engine

export type SyncEngine<
  T extends Record<string, Row> = Record<string, Row>,
  Q extends Record<string, Row> = Record<never, never>,
> = Awaited<ReturnType<typeof openSyncEngine<T, Q>>>

/**
 * Opens the user's local database and returns the engine over it. Nothing syncs until `start()`.
 */
export async function openSyncEngine<
  T extends Record<string, Row> = Record<string, Row>,
  Q extends Record<string, Row> = Record<never, never>,
>(options: SyncEngineOptions) {
  const resources = new Map<string, XSync>(
    options.resources !== undefined ? options.resources.map((r) => [r.model, r]) : resourcesOf(options.document)
  )
  const queuedModels = new Map(
    Object.entries(options.queued ?? {}).map(([name, model]) => [name, { primary_key: 'id', ...model }])
  )
  for (const name of queuedModels.keys()) {
    if (resources.has(name)) throw new Error(`sync: ${name} is synced, and so it can't be among the queued models`)
  }
  const now = options.now ?? (() => Date.now())
  // Fail at once rather than at the first write, which is where a missing polyfill would otherwise show.
  if ((options.generateId === undefined || options.generateKey === undefined) && !hasRandomValues()) {
    throw noRandomValues('openSyncEngine', 'generateId and generateKey')
  }
  const generateId = options.generateId ?? (() => uuid7(now()))
  const generateKey = options.generateKey ?? (() => randomUUID('openSyncEngine', 'generateKey'))
  const baseFetch: typeof fetch = options.fetch ?? ((input, init) => fetch(input, init))
  const strategy = options.push ?? batchPush
  const { debounce, interval, backoff } = options
  const dbName = options.name ?? defaultSyncName(options.user)
  const url = (path: string) => options.baseUrl.replace(/\/+$/, '') + path
  const syncPath = (options.syncPath ?? DEFAULT_SYNC_PATH).replace(/\/+$/, '')
  const syncUrl = (path: string) => url(syncPath + path)
  const protocolHeaders = () => ({ [options.protocolHeader ?? DEFAULT_SYNC_PROTOCOL_HEADER]: String(PROTOCOL_VERSION) })

  const rowTables: TableDef[] = [...resources.values()].map((resource) => ({
    name: tableOf(resource.model),
    indexes: ['all', 'scope', ...resource.indexed.map((_, i) => `i${i}`)],
  }))
  const store: Store = await options.adapter.open(dbName, [
    // Stryker disable next-line ArrayDeclaration: an index on a table nothing ranges by index changes nothing
    { name: META, indexes: [] },
    { name: OUTBOX, indexes: ['row', 'state'] },
    // Stryker disable next-line ArrayDeclaration: an index on a table nothing ranges by index changes nothing
    { name: DEAD, indexes: [] },
    { name: STAGING, indexes: ['snap'] },
    ...rowTables,
  ])
  const allTables = [META, OUTBOX, DEAD, STAGING, ...rowTables.map((t) => t.name)]
  const storedMode = await read((tx) => tx.get<SyncMode>(META, 'mode'))

  // ---------------------------------------------------------------- events

  const listeners = new Set<(event: SyncEvent) => void>()
  const statusListeners = new Set<() => void>()
  let status: SyncStatus = {
    mode: storedMode ?? 'online',
    online: true,
    syncing: false,
    paused: null,
    lastSyncedAt: null,
    pending: 0,
    conflicts: 0,
    dead: 0,
    // Stryker disable next-line ArrayDeclaration: opening reads the stored loading scopes over it before anyone can look
    loading: [],
    error: null,
  }
  const channel =
    (options.broadcast ?? typeof BroadcastChannel !== 'undefined') ? new BroadcastChannel(dbName) : undefined

  function setStatus(change: Partial<SyncStatus>) {
    const next = { ...status, ...change }
    if ((Object.keys(next) as (keyof SyncStatus)[]).every((key) => next[key] === status[key])) return
    status = next
    for (const listener of statusListeners) listener()
  }

  async function refreshCounts() {
    const counts = await pendingCounts()
    const state = await read((tx) => stateOf(tx))
    setStatus({
      pending: counts.pending + counts.sending + counts.conflicts,
      conflicts: counts.conflicts,
      dead: counts.dead,
      loading: state.loading,
    })
  }

  function emit(event: SyncEvent, local: boolean) {
    for (const listener of listeners) listener(event)
    if (local) channel?.postMessage(event)
    // Stryker disable next-line ConditionalExpression: counting again after a change the outbox did not see finds the same counts
    if (event.outbox) refreshCounts().catch(() => undefined)
  }
  if (channel !== undefined) {
    channel.onmessage = (message: MessageEvent<SyncEvent | { mode: SyncMode }>) => {
      if ('mode' in message.data) setStatus({ mode: message.data.mode })
      else emit(message.data, false)
    }
  }

  let progress: SyncProgress | null = null
  const progressListeners = new Set<() => void>()
  let reporter: Run['onProgress']

  function setProgress(next: SyncProgress | null) {
    progress = next
    for (const listener of progressListeners) listener()
  }

  function report(next: SyncProgress) {
    setProgress(next)
    try {
      // Stryker disable next-line OptionalChaining: calling a missing reporter throws inside the try that swallows an observer's throw
      reporter?.(next)
    } catch {
      // An observer that throws never stops the sync.
    }
  }

  // ---------------------------------------------------------------- transactions

  /** A read-write transaction over every table, announcing what it touched once it commits. */
  async function write<R>(fn: (tx: StoreTx, touched: SyncEvent) => Promise<R>): Promise<R> {
    const touched: SyncEvent = { models: [], outbox: false }
    const result = await store.transaction(allTables, 'readwrite', (tx) => fn(tx, touched))
    touched.models = [...new Set(touched.models)]
    if (touched.models.length > 0 || touched.outbox) emit(touched, true)
    return result
  }

  function read<R>(fn: (tx: StoreTx) => Promise<R>): Promise<R> {
    return store.transaction(allTables, 'readonly', fn)
  }

  async function stateOf(tx: StoreTx): Promise<State> {
    return (await tx.get<State>(META, 'state')) ?? initialState()
  }

  function resourceOf(model: string): XSync {
    const resource = resources.get(model)
    if (resource === undefined) throw new Error(`sync: ${model} is not a synced resource`)
    return resource
  }

  async function entriesOf(tx: StoreTx, model: string, id: string): Promise<Entry[]> {
    const row = rowKeyOf(model, id)
    return (await tx.range<Entry>(OUTBOX, { index: 'row', lower: row, upper: row })).map((r) => r.value)
  }

  async function putEntry(tx: StoreTx, entry: Entry, touched: SyncEvent) {
    touched.outbox = true
    await tx.put(OUTBOX, seqKey(entry.seq), entry, { row: rowKeyOf(entry.model, entry.id), state: entry.state })
  }

  async function dropEntry(tx: StoreTx, entry: Entry, touched: SyncEvent) {
    touched.outbox = true
    await tx.delete(OUTBOX, seqKey(entry.seq))
  }

  async function bury(
    tx: StoreTx,
    entry: Entry,
    reason: DeadReason,
    status: number,
    errors: unknown,
    touched: SyncEvent
  ) {
    await dropEntry(tx, entry, touched)
    const letter: DeadLetter = { entry: { ...entry, state: 'pending' }, status, errors, reason, at: now() }
    await tx.put(DEAD, seqKey(entry.seq), letter)
  }

  /**
   * Stores a row from its server copy and its queued writes, or forgets it when it has neither. A
   * model no longer synced has no table, and nothing is stored.
   */
  async function saveRow(tx: StoreTx, model: string, id: string, server: ServerCopy | null, touched: SyncEvent) {
    const resource = resources.get(model)
    if (resource === undefined) {
      // A queued edit's model: whoever shows its rows hears that one changed.
      touched.models.push(model)
      return null
    }
    const entries = await entriesOf(tx, model, id)
    const local = materialize(server, entries)
    touched.models.push(model)
    // Stryker disable next-line ConditionalExpression,BlockStatement: a record with neither copy is in no index, so no read sees it - only its space differs
    if (server === null && entries.length === 0) {
      await tx.delete(tableOf(model), id)
      return local
    }
    const index: Record<string, string | undefined> = {}
    const scopeRow = server?.data ?? local
    if (scopeRow !== null) index.scope = scopeOf(resource, scopeRow)
    if (local !== null) {
      // Stryker disable next-line StringLiteral: every present row shares the one value, whatever it is
      index.all = ''
      resource.indexed.forEach((fields, i) => {
        index[`i${i}`] = encodeKey(fields.map((field) => local[field]))
      })
    }
    const record: RowRecord = { server, local }
    await tx.put(tableOf(model), id, record, index as IndexValues)
    return local
  }

  async function serverOf(tx: StoreTx, model: string, id: string): Promise<ServerCopy | null> {
    if (!resources.has(model)) return null
    return (await tx.get<RowRecord>(tableOf(model), id))?.server ?? null
  }

  // ---------------------------------------------------------------- opening: schema hashes

  await write(async (tx, touched) => {
    const state = await stateOf(tx)
    for (const resource of resources.values()) {
      const known = state.hashes[resource.model]
      if (known === resource.hash) continue
      // A changed table is dropped - keeping the rows that still have writes queued - and snapshotted
      // again. A table first seen after the first sync needs a snapshot of its own too.
      const records = await tx.range<RowRecord>(tableOf(resource.model))
      for (const { key, value } of records) {
        const entries = await entriesOf(tx, resource.model, key)
        // Kept with its server copy, whose etag its queued write still needs, until the snapshot.
        if (entries.length === 0) await tx.delete(tableOf(resource.model), key)
        else await saveRow(tx, resource.model, key, value.server, touched)
      }
      if (state.cursor !== null && !state.resnapshot.includes(resource.model)) state.resnapshot.push(resource.model)
      state.hashes[resource.model] = resource.hash
    }
    for (const model of Object.keys(state.hashes)) {
      if (!resources.has(model)) delete state.hashes[model]
    }
    await tx.put(META, 'state', state)
  })

  // ---------------------------------------------------------------- reading

  async function get<M extends keyof T & string>(model: M, id: string): Promise<T[M] | undefined> {
    resourceOf(model)
    const record = await read((tx) => tx.get<RowRecord>(tableOf(model), id))
    return (record?.local ?? undefined) as T[M] | undefined
  }

  function rangeOf(model: string, query: LocalQuery) {
    const resource = resourceOf(model)
    const wanted = query.index
    if (wanted === undefined) {
      if (query.equals !== undefined || query.lower !== undefined || query.upper !== undefined) {
        throw new Error(`sync: a query of ${model} by bounds names the index they bound`)
      }
      return { index: 'all' }
    }
    const position = resource.indexed.findIndex(
      (fields) => fields.length === wanted.length && fields.every((field, i) => field === wanted[i])
    )
    if (position === -1) throw new Error(`sync: ${model} has no index on ${wanted.join(', ')}`)
    return { index: `i${position}`, ...boundsOf(query) }
  }

  async function query<M extends keyof T & string>(model: M, query: LocalQuery = {}): Promise<T[M][]> {
    const range = rangeOf(model, query)
    const records = await read((tx) =>
      tx.range<RowRecord>(tableOf(model), {
        ...range,
        offset: query.offset,
        limit: query.limit,
        reverse: query.reverse,
      })
    )
    return records.map((record) => record.value.local as T[M])
  }

  async function count(model: keyof T & string, query: LocalQuery = {}): Promise<number> {
    const range = rangeOf(model, query)
    return read((tx) => tx.count(tableOf(model), range))
  }

  // ---------------------------------------------------------------- writing

  async function enqueue(
    tx: StoreTx,
    touched: SyncEvent,
    entry: Omit<Entry, 'seq' | 'key' | 'protocol' | 'state' | 'attempts' | 'createdAt'>
  ) {
    const state = await stateOf(tx)
    state.seq += 1
    await tx.put(META, 'state', state)
    await putEntry(
      tx,
      {
        ...entry,
        seq: state.seq,
        key: generateKey(),
        protocol: PROTOCOL_VERSION,
        state: 'pending',
        attempts: 0,
        createdAt: now(),
      },
      touched
    )
  }

  /** The row's last entry, when it can still take more: queued and not yet sent. */
  function foldable(entries: Entry[]): Entry | undefined {
    const tail = entries[entries.length - 1]
    return tail?.state === 'pending' ? tail : undefined
  }

  async function create<M extends keyof T & string>(model: M, input: Partial<T[M]>): Promise<T[M]> {
    resourceOf(model)
    const created = await write((tx, touched) => createIn(tx, touched, model, input as Row))
    afterWrite()
    return created as T[M]
  }

  async function createIn(tx: StoreTx, touched: SyncEvent, model: string, input: Row): Promise<Row | null> {
    const resource = resourceOf(model)
    const id = String(input[resource.primary_key] ?? generateId())
    const row: Row = { ...input, [resource.primary_key]: id }
    const server = await serverOf(tx, model, id)
    if (materialize(server, await entriesOf(tx, model, id)) !== null) throw new RowExistsError(model, id)
    await enqueue(tx, touched, { model, id, method: 'POST', body: row, base: {} })
    return saveRow(tx, model, id, server, touched)
  }

  async function update<M extends keyof T & string>(model: M, id: string, patch: Partial<T[M]>): Promise<T[M]> {
    resourceOf(model)
    const updated = await write((tx, touched) => updateIn(tx, touched, model, id, patch as Row))
    afterWrite()
    return updated as T[M]
  }

  async function updateIn(tx: StoreTx, touched: SyncEvent, model: string, id: string, patch: Row): Promise<Row | null> {
    const resource = resourceOf(model)
    const changes: Row = { ...patch }
    delete changes[resource.primary_key]
    const server = await serverOf(tx, model, id)
    const entries = await entriesOf(tx, model, id)
    const local = materialize(server, entries)
    if (local === null) throw new RowNotFoundError(model, id)
    const tail = foldable(entries)
    if (tail !== undefined) {
      // Folded into the queued write: a create takes the fields into its body; an update keeps the
      // base of each field it already changed, and takes the base of each new one from now.
      for (const field of Object.keys(changes)) {
        if (tail.method === 'PATCH' && !(field in tail.body!)) tail.base[field] = local[field]
      }
      tail.body = { ...tail.body, ...changes }
      await putEntry(tx, tail, touched)
    } else {
      const base = Object.fromEntries(Object.keys(changes).map((field) => [field, local[field]]))
      await enqueue(tx, touched, { model, id, method: 'PATCH', body: changes, base })
    }
    return saveRow(tx, model, id, server, touched)
  }

  /**
   * The one row `match` names, changed by `patch` - or, when there is none, created from both. Looked up
   * and written in one transaction, so two upserts never both create: the second finds the first's row
   * even before a live query shows it.
   *
   * `match` names the primary key, or exactly the fields of one `indexed` entry, in any order. More than
   * one matching row is an `AmbiguousMatchError`.
   */
  async function upsert<M extends keyof T & string>(
    model: M,
    match: Partial<T[M]>,
    patch: Partial<T[M]> = {}
  ): Promise<T[M]> {
    const resource = resourceOf(model)
    const fields = Object.keys(match)
    const byKey = fields.length === 1 && fields[0] === resource.primary_key
    const position = resource.indexed.findIndex(
      (indexed) => indexed.length === fields.length && fields.every((field) => indexed.includes(field))
    )
    if (!byKey && position === -1) throw new Error(`sync: ${model} has no index on ${fields.join(', ')}`)
    const written = await write(async (tx, touched) => {
      let ids: string[]
      if (byKey) {
        const id = String((match as Row)[resource.primary_key])
        ids = (await tx.get<RowRecord>(tableOf(model), id))?.local ? [id] : []
      } else {
        const values = resource.indexed[position].map((field) => (match as Row)[field])
        const key = encodeKey(values)
        const records = await tx.range<RowRecord>(tableOf(model), { index: `i${position}`, lower: key, upper: key })
        ids = records.map((record) => record.key)
      }
      if (ids.length > 1) throw new AmbiguousMatchError(model, ids)
      if (ids.length === 1) return updateIn(tx, touched, model, ids[0], patch as Row)
      return createIn(tx, touched, model, { ...match, ...patch } as Row)
    })
    afterWrite()
    return written as T[M]
  }

  async function remove(model: keyof T & string, id: string): Promise<void> {
    resourceOf(model)
    await write(async (tx, touched) => {
      const server = await serverOf(tx, model, id)
      const entries = await entriesOf(tx, model, id)
      if (materialize(server, entries) === null) throw new RowNotFoundError(model, id)
      const tail = foldable(entries)
      if (tail?.method === 'POST') {
        // Never sent: the create and the delete cancel out.
        await dropEntry(tx, tail, touched)
      } else if (tail !== undefined) {
        tail.method = 'DELETE'
        delete tail.body
        await putEntry(tx, tail, touched)
      } else {
        await enqueue(tx, touched, { model, id, method: 'DELETE', base: {} })
      }
      await saveRow(tx, model, id, server, touched)
    })
    afterWrite()
  }

  // ---------------------------------------------------------------- queued edits of rows not kept here

  function queuedModelOf(name: string) {
    const model = queuedModels.get(name)
    if (model === undefined) throw new Error(`sync: ${name} is not among the queued models`)
    return model
  }

  /**
   * Queues an edit of a row this device does not keep, for a model named in `queued`. It goes out as a
   * PATCH on the version it was made on, and waits, conflicts and dies as a synced write does. A second
   * edit of the row folds into one still waiting.
   */
  async function queueUpdate<M extends keyof Q & string>(name: M, id: string, patch: Partial<Q[M]>, on: QueuedOn) {
    const { primary_key: primaryKey } = queuedModelOf(name)
    if (!on.etag) throw new Error(`sync: a queued edit of ${name} needs the etag of the row it was made on`)
    const { [primaryKey]: _, ...changes } = patch as Row
    const label = on.label === undefined ? {} : { label: on.label }
    await write(async (tx, touched) => {
      const entries = await entriesOf(tx, name, id)
      const shown = materialize({ etag: on.etag, data: on.row }, entries) as Row
      const tail = foldable(entries)
      const base = Object.fromEntries(Object.keys(changes).map((field) => [field, shown[field]]))
      if (tail === undefined) {
        await enqueue(tx, touched, { model: name, id, method: 'PATCH', body: changes, base, etag: on.etag, ...label })
      } else {
        const folded = { ...tail, ...label, body: { ...tail.body, ...changes }, base: { ...base, ...tail.base } }
        await putEntry(tx, folded, touched)
      }
      touched.models.push(name)
    })
    afterWrite()
  }

  /** A row the app loaded, with the edits still queued for it on top. */
  async function withQueued<M extends keyof Q & string>(name: M, row: Q[M]): Promise<Q[M]> {
    const { primary_key: primaryKey } = queuedModelOf(name)
    const entries = await read((tx) => entriesOf(tx, name, String(row[primaryKey])))
    return materialize({ etag: '', data: row }, entries) as Q[M]
  }

  // ---------------------------------------------------------------- the outbox, read and resolved

  async function pendingCounts(): Promise<PendingCounts> {
    const inState = (tx: StoreTx, state: Entry['state']) =>
      tx.count(OUTBOX, { index: 'state', lower: state, upper: state })
    return read(async (tx) => ({
      pending: await inState(tx, 'pending'),
      sending: await inState(tx, 'sending'),
      conflicts: await inState(tx, 'conflict'),
      dead: await tx.count(DEAD),
    }))
  }

  async function pendingEntries(page: PageQuery & { state?: Entry['state'] } = {}): Promise<Entry[]> {
    const range = page.state === undefined ? {} : { index: 'state', lower: page.state, upper: page.state }
    return read(async (tx) =>
      (await tx.range<Entry>(OUTBOX, { ...range, offset: page.offset, limit: page.limit })).map((r) => r.value)
    )
  }

  async function pendingFor(model: (keyof T | keyof Q) & string, id: string): Promise<Entry[]> {
    return read((tx) => entriesOf(tx, model, id))
  }

  async function conflictOf(tx: StoreTx, seq: number): Promise<Entry> {
    const entry = await tx.get<Entry>(OUTBOX, seqKey(seq))
    if (entry?.state !== 'conflict') throw new Error(`sync: entry ${seq} is not in conflict`)
    return entry
  }

  /** Resolves a conflict for the server: the row's queued writes are dropped and its row shows theirs. */
  async function takeTheirs(seq: number): Promise<void> {
    await write(async (tx, touched) => {
      const entry = await conflictOf(tx, seq)
      for (const queued of await entriesOf(tx, entry.model, entry.id)) await dropEntry(tx, queued, touched)
      await saveRow(tx, entry.model, entry.id, await serverOf(tx, entry.model, entry.id), touched)
    })
  }

  /** Resolves a conflict for this device: the write goes again, against the server's current version. */
  async function keepMine(seq: number): Promise<void> {
    await write(async (tx, touched) => {
      const entry = await conflictOf(tx, seq)
      const { current, etag, hidden } = entry.conflict as NonNullable<Entry['conflict']>
      if (!hidden) for (const field of Object.keys(entry.base)) entry.base[field] = current[field]
      if (entry.etag !== undefined) entry.etag = etag
      delete entry.conflict
      await putEntry(tx, { ...entry, state: 'pending', key: generateKey() }, touched)
      await saveRow(tx, entry.model, entry.id, await serverOf(tx, entry.model, entry.id), touched)
    })
    scheduleSync(0)
  }

  /**
   * Cancels a write that is still waiting: its row goes back to the server's copy and whatever else is
   * queued for it. False, changing nothing, when it no longer waits: it is being sent, was sent, or is in
   * conflict. A create that other rows' writes name is a `DependentWritesError`; cancel those first.
   */
  async function discardPending(seq: number): Promise<boolean> {
    return write(async (tx, touched) => {
      const entry = await tx.get<Entry>(OUTBOX, seqKey(seq))
      if (entry?.state !== 'pending') return false
      const { model, id } = entry
      const queue = (await tx.range<Entry>(OUTBOX)).map((r) => r.value)
      const isSameRow = (other: Entry) => other.model === model && other.id === id
      if (entry.method === 'POST') {
        const waiting = queue.filter((other) => other.id !== id && referencesOf(other.body).has(id))
        if (waiting.length > 0) throw new DependentWritesError(waiting.map((other) => other.seq))
      }
      await dropEntry(tx, entry, touched)
      for (const later of queue.filter((other) => isSameRow(other) && other.seq > seq)) {
        // Without its create there is no row to change. Otherwise it was made on this write's values.
        if (entry.method === 'POST') await dropEntry(tx, later, touched)
        else {
          const base = Object.keys(later.base).map((field) => [field, { ...later.base, ...entry.base }[field]])
          await putEntry(tx, { ...later, base: Object.fromEntries(base) }, touched)
        }
      }
      await saveRow(tx, model, id, await serverOf(tx, model, id), touched)
      return true
    })
  }

  async function deadLetters(page: PageQuery = {}): Promise<DeadLetter[]> {
    return read(async (tx) =>
      (await tx.range<DeadLetter>(DEAD, { offset: page.offset, limit: page.limit })).map((r) => r.value)
    )
  }

  /** Every dead letter, to save or send somewhere before discarding them. */
  function exportDead(): Promise<DeadLetter[]> {
    return deadLetters()
  }

  async function letterOf(tx: StoreTx, seq: number): Promise<DeadLetter> {
    const letter = await tx.get<DeadLetter>(DEAD, seqKey(seq))
    if (letter === undefined) throw new Error(`sync: there is no dead letter ${seq}`)
    return letter
  }

  /** Puts a dead letter back in the queue, in its old place, under a new key. */
  async function retryDead(seq: number): Promise<void> {
    await write(async (tx, touched) => {
      const letter = await letterOf(tx, seq)
      await tx.delete(DEAD, seqKey(seq))
      await putEntry(tx, { ...letter.entry, state: 'pending', key: generateKey() }, touched)
      await saveRow(
        tx,
        letter.entry.model,
        letter.entry.id,
        await serverOf(tx, letter.entry.model, letter.entry.id),
        touched
      )
    })
    scheduleSync(0)
  }

  async function discardDead(seq: number): Promise<void> {
    await write(async (tx, touched) => {
      await letterOf(tx, seq)
      touched.outbox = true
      await tx.delete(DEAD, seqKey(seq))
    })
  }

  // ---------------------------------------------------------------- the network

  /** A request to a sync route: `path` is under `syncPath`. */
  async function request(path: string, init: RequestInit): Promise<Response> {
    try {
      const response = await baseFetch(syncUrl(path), init)
      setStatus({ online: true })
      return response
    } catch (error) {
      setStatus({ online: false })
      throw new SyncUnreachableError(error)
    }
  }

  async function refusal(response: Response, path: string): Promise<never> {
    if (response.status === 404) throw notFound(syncUrl(path))
    // Stryker disable next-line ArrowFunction: a body that is not JSON reads as no code either way
    const body: { code?: unknown } = await response.json().catch(() => ({}))
    if (response.status === 400 && body?.code === 'sync_protocol_unsupported') {
      throw new SyncPausedError('unsupported')
    }
    if (response.status === 401 || response.status === 403) throw new SyncPausedError('unauthorized')
    if (response.status === 429 || response.status >= 500)
      throw new SyncUnreachableError(response.status, retryAfterOf(response))
    throw new Fatal(`sync: the server answered ${response.status}`)
  }

  /** The server's push limits, read from its capabilities, or from a 413. */
  let serverLimits: Omit<Capabilities['push'], 'backend'> | undefined

  async function limits() {
    if (serverLimits === undefined && strategy === batchPush) {
      const response = await request('/capabilities', { headers: protocolHeaders() })
      if (response.status !== 200) await refusal(response, '/capabilities')
      serverLimits = ((await response.json()) as Capabilities).push
    }
    // The smaller of the project's limit and the server's; neither has one by default.
    const caps = [serverLimits?.max_entries, options.batchSize].filter((n): n is number => typeof n === 'number')
    return { maxEntries: Math.min(...caps), maxBytes: serverLimits?.max_bytes ?? Infinity }
  }

  // ---------------------------------------------------------------- pull

  function covering(open: Snapshot[], model: string, scope: string): Snapshot | undefined {
    return open.find(
      (snapshot) =>
        (snapshot.model === null || snapshot.model === model) && (snapshot.scope === null || snapshot.scope === scope)
    )
  }

  /** The server's word on a row: its new copy, or that it is gone. */
  async function applyServer(tx: StoreTx, model: string, id: string, server: ServerCopy | null, touched: SyncEvent) {
    if (server === null) {
      for (const entry of await entriesOf(tx, model, id)) {
        if (entry.method === 'DELETE') await dropEntry(tx, entry, touched)
        // An update to a row that is gone can never land; a create stays, its own answer will tell.
        else if (entry.method === 'PATCH') await bury(tx, entry, 'deleted', 0, null, touched)
      }
    }
    await saveRow(tx, model, id, server, touched)
  }

  async function dropScope(tx: StoreTx, scope: string, touched: SyncEvent) {
    for (const resource of resources.values()) {
      const rows = await tx.range<RowRecord>(tableOf(resource.model), { index: 'scope', lower: scope, upper: scope })
      for (const { key } of rows) {
        for (const entry of await entriesOf(tx, resource.model, key)) await bury(tx, entry, 'revoked', 0, null, touched)
        touched.models.push(resource.model)
        await tx.delete(tableOf(resource.model), key)
      }
    }
  }

  async function dropStaging(tx: StoreTx, snapshot: Snapshot) {
    const id = snapshotId(snapshot)
    for (const { key } of await tx.range(STAGING, { index: 'snap', lower: id, upper: id }))
      await tx.delete(STAGING, key)
  }

  async function swap(tx: StoreTx, snapshot: Snapshot, touched: SyncEvent) {
    const id = snapshotId(snapshot)
    const staged = await tx.range<{ model: string; id: string; etag: string; data: Row }>(STAGING, {
      index: 'snap',
      lower: id,
      upper: id,
    })
    const present = new Set(staged.map(({ value }) => rowKeyOf(value.model, value.id)))
    for (const resource of resources.values()) {
      if (snapshot.model !== null && snapshot.model !== resource.model) continue
      const range = snapshot.scope === null ? {} : { index: 'scope', lower: snapshot.scope, upper: snapshot.scope }
      for (const { key, value } of await tx.range<RowRecord>(tableOf(resource.model), range)) {
        // A row the snapshot does not hold is gone; one only this device has made is not the server's.
        // Stryker disable next-line ConditionalExpression: a row only this device has keeps its create, which shows it either way
        if (value.server !== null && !present.has(rowKeyOf(resource.model, key))) {
          await applyServer(tx, resource.model, key, null, touched)
        }
      }
    }
    for (const { key, value } of staged) {
      await applyServer(tx, value.model, value.id, { etag: value.etag, data: value.data }, touched)
      await tx.delete(STAGING, key)
    }
  }

  /** What a page brought: live changes, and the snapshot it last added to. */
  interface Seen {
    live: number
    snapshot: Snapshot | null
  }

  async function applyPage(page: ChangesPage, requested: string | null, etag: string | null): Promise<Seen> {
    return write(async (tx, touched) => {
      const state = await stateOf(tx)
      const seen: Seen = { live: 0, snapshot: null }
      for (const change of page.changes) await applyChange(tx, state, change, touched, seen)
      state.cursor = page.cursor
      state.feed = etag === null ? null : { cursor: requested, etag }
      await tx.put(META, 'state', state)
      return seen
    })
  }

  async function applyChange(tx: StoreTx, state: State, change: Change, touched: SyncEvent, seen: Seen) {
    switch (change.op) {
      case 'scope_granted':
        if (!state.loading.includes(change.scope)) state.loading.push(change.scope)
        return
      case 'scope_revoked':
        for (const snapshot of state.open.filter((s) => s.scope === change.scope)) await dropStaging(tx, snapshot)
        // Stryker disable next-line MethodExpression,ConditionalExpression: nothing more of a revoked scope arrives, so its snapshot left open stages nothing
        state.open = state.open.filter((s) => s.scope !== change.scope)
        state.loading = state.loading.filter((scope) => scope !== change.scope)
        await dropScope(tx, change.scope, touched)
        return
      case 'snapshot_begin':
        state.open.push({ scope: change.scope, model: change.model, received: 0, total: change.total ?? null })
        state.resnapshot = state.resnapshot.filter((model) => model !== change.model)
        return
      case 'snapshot_end': {
        const snapshot = { scope: change.scope, model: change.model }
        seen.snapshot = state.open.find((s) => snapshotId(s) === snapshotId(snapshot)) ?? seen.snapshot
        await swap(tx, snapshot, touched)
        state.open = state.open.filter((s) => snapshotId(s) !== snapshotId(snapshot))
        state.loading = state.loading.filter((scope) => scope !== change.scope)
        return
      }
      case 'upsert': {
        const resource = resources.get(change.model)
        if (resource === undefined) return
        const snapshot = covering(state.open, change.model, scopeOf(resource, change.data))
        if (snapshot !== undefined) {
          snapshot.received = (snapshot.received ?? 0) + 1
          seen.snapshot = snapshot
          await tx.put(
            STAGING,
            stagingKey(snapshotId(snapshot), change.model, change.id),
            { model: change.model, id: change.id, etag: change.etag, data: change.data },
            { snap: snapshotId(snapshot) }
          )
          return
        }
        seen.live += 1
        await applyServer(tx, change.model, change.id, { etag: change.etag, data: change.data }, touched)
        return
      }
      case 'delete':
        seen.live += 1
        await applyServer(tx, change.model, change.id, null, touched)
    }
  }

  /** Throws instead of reaching the network once the engine has gone offline, or the run was stopped. */
  function guard(run: Run) {
    if (status.mode === 'offline') throw new OfflineModeError()
    run.signal?.throwIfAborted()
  }

  async function pull(run: Run) {
    for (;;) {
      guard(run)
      const state = await read((tx) => stateOf(tx))
      const params = new URLSearchParams()
      if (state.cursor !== null) params.set('cursor', state.cursor)
      if (options.pageSize !== undefined) params.set('limit', String(options.pageSize))
      for (const model of state.resnapshot) params.append('snapshot', model)
      const headers: Record<string, string> = protocolHeaders()
      const quiet = state.resnapshot.length === 0 && state.feed !== null && state.feed.cursor === state.cursor
      if (quiet) headers['If-None-Match'] = (state.feed as NonNullable<State['feed']>).etag
      const response = await request(`/changes?${params}`, { headers })
      if (response.status === 304) return
      if (response.status === 410) {
        // Past retention: start over from a full snapshot, which stages beside what is shown.
        await write(async (tx) => {
          const current = await stateOf(tx)
          for (const snapshot of current.open) await dropStaging(tx, snapshot)
          await tx.put(META, 'state', { ...initialState(), seq: current.seq, hashes: current.hashes })
        })
        continue
      }
      if (response.status !== 200) await refusal(response, '/changes')
      const page = (await response.json()) as ChangesPage
      const seen = await applyPage(page, state.cursor, response.headers.get('ETag'))
      run.received += seen.live
      const { snapshot } = seen
      if (snapshot !== null) {
        const { scope, model, received = 0, total = null } = snapshot
        report({ phase: 'snapshot', scope, model, received, total })
      } else report({ phase: 'pull', received: run.received, remaining: page.remaining ?? null })
      if (!page.has_more) return
    }
  }

  // ---------------------------------------------------------------- push

  async function flush(run: Run) {
    // Whether this flush has sent anything, so its last batch's progress is reported once settled.
    let moved = false
    for (;;) {
      guard(run)
      const { maxEntries, maxBytes } = await limits()
      // Reading the capabilities was a request of its own, which going offline may have waited out.
      guard(run)
      const { selected, left, viaRest } = await write(async (tx, touched) => {
        const entries = (await tx.range<Entry>(OUTBOX)).map((r) => r.value)
        const deadCreates = new Set(
          (await tx.range<DeadLetter>(DEAD))
            .map((r) => r.value.entry)
            .filter((e) => e.method === 'POST')
            .map((e) => e.id)
        )
        const servers = new Map<string, ServerCopy | null>()
        for (const entry of entries)
          servers.set(rowKeyOf(entry.model, entry.id), await serverOf(tx, entry.model, entry.id))
        const wireOf = (entry: Entry): PushEntry => {
          const wire: PushEntry = { key: entry.key, method: entry.method, model: entry.model, id: entry.id }
          if (entry.body !== undefined) wire.body = entry.body
          const etag = entry.etag ?? servers.get(rowKeyOf(entry.model, entry.id))?.etag
          if (entry.method !== 'POST' && etag !== undefined) wire.if_match = etag
          return wire
        }
        const select = (viaRest: boolean) => {
          const only = (entry: Entry) => queuedModels.has(entry.model) === viaRest
          // The server's limit on bytes is its push route's.
          const bounds = { maxEntries, maxBytes: viaRest ? Infinity : maxBytes, through: run.through, only }
          return selectBatch(entries, bounds, deadCreates, wireOf)
        }
        // The push route knows only the synced models, so queued edits go by themselves, after.
        const { batch: synced, tooLarge } = select(false)
        const viaRest = synced.length === 0
        const batch = viaRest ? select(true).batch : synced
        for (const entry of tooLarge) {
          await bury(tx, entry, 'too_large', 413, null, touched)
          await saveRow(
            tx,
            entry.model,
            entry.id,
            servers.get(rowKeyOf(entry.model, entry.id)) as ServerCopy | null,
            touched
          )
        }
        for (const { entry } of batch) await putEntry(tx, { ...entry, state: 'sending' }, touched)
        const eligible = entries.filter((e) => e.state !== 'conflict' && e.seq <= run.through)
        return { selected: batch, left: eligible.length - tooLarge.length, viaRest }
      })
      if (moved || selected.length > 0) report({ phase: 'push', sent: run.sent, total: run.sent + left })
      if (selected.length === 0) return

      let response
      try {
        response = await (viaRest ? restPush : strategy)(
          selected.map((s) => s.wire),
          {
            fetch: (input, init) => baseFetch(input, init),
            url,
            syncUrl,
            protocolHeaders: protocolHeaders(),
            resources: viaRest ? queuedModels : resources,
          }
        )
        setStatus({ online: true })
      } catch (error) {
        setStatus({ online: false })
        await requeue(selected.map((s) => s.entry))
        throw new SyncUnreachableError(error)
      }
      const settled = await settle(
        selected.map((s) => s.entry),
        response.results
      )
      // Only what the server answered: a refused batch is sent again.
      run.sent += response.results.length
      moved = true
      if (response.refused !== undefined) {
        const { status: code, body, retryAfter } = response.refused
        if (code === 413) {
          const tooLarge = body as PushTooLarge
          serverLimits = { max_entries: tooLarge.max_entries, max_bytes: tooLarge.max_bytes }
          continue
        }
        if (code === 400 && (body as { code?: string } | null)?.code === 'sync_protocol_unsupported')
          throw new SyncPausedError('unsupported')
        if (code === 401 || code === 403) throw new SyncPausedError('unauthorized')
        if (code === 404) throw notFound(syncUrl('/push'))
        if (code === 429 || code >= 500) throw new SyncUnreachableError(code, retryAfter)
        throw new Fatal(`sync: the push was refused with ${code}`)
      }
      if (settled.paused !== null) throw new SyncPausedError(settled.paused)
      if (settled.retry) throw new SyncUnreachableError('an entry asked to be retried')
    }
  }

  /** Puts entries sent without an answer back in the queue, under their old keys. */
  async function requeue(sent: Entry[]) {
    await write(async (tx, touched) => {
      for (const entry of sent) await putEntry(tx, { ...entry, state: 'pending' }, touched)
    })
  }

  /** A queued edit's conflict: the server's values of the fields it changes, and no more of the row. */
  function queuedConflictOf(entry: Entry, { current, etag = entry.etag! }: PushResult): Entry['conflict'] {
    if (!current) return { current: {}, etag, hidden: true }
    return { current: Object.fromEntries(Object.keys(entry.body!).map((field) => [field, current[field]])), etag }
  }

  /** Applies each result to its entry; an entry with none goes back to the queue under its old key. */
  async function settle(sent: Entry[], results: PushResult[]) {
    const byKey = new Map(results.map((result) => [result.key, result]))
    const failed = (entry: Entry) => {
      const result = byKey.get(entry.key)
      return result === undefined || result.status >= 300
    }
    const failedCreates = new Set(sent.filter((e) => e.method === 'POST' && failed(e)).map((e) => e.id))
    let paused: PausedReason | null = null
    let retry = false
    await write(async (tx, touched) => {
      for (const entry of sent) {
        const result = byKey.get(entry.key)
        const server = await serverOf(tx, entry.model, entry.id)
        if (result === undefined) {
          // Uncertain: sent again later under the same key, after a backoff - never in a tight loop.
          await putEntry(tx, { ...entry, state: 'pending' }, touched)
          retry = true
          continue
        }
        const queued = queuedModels.get(entry.model)
        let outcome = outcomeOf(entry, result, queued)
        const waitedOnFailure = [...referencesOf(entry.body)].some((id) => id !== entry.id && failedCreates.has(id))
        // Stryker disable next-line StringLiteral: the switch's default branch is the retry branch
        if (outcome !== 'done' && waitedOnFailure) outcome = 'retry'
        // Back in the queue under a new key: a definite non-2xx committed nothing.
        const again = () => ({ ...entry, state: 'pending' as const, key: generateKey(), attempts: entry.attempts + 1 })
        switch (outcome) {
          case 'done': {
            await dropEntry(tx, entry, touched)
            let next = server
            if (entry.method === 'DELETE') next = null
            else if (result.data !== undefined) next = { etag: result.etag ?? '', data: result.data }
            await saveRow(tx, entry.model, entry.id, next, touched)
            if (queued && result.etag !== undefined) {
              // An edit made while this one was out is on top of the version this one made.
              for (const later of await entriesOf(tx, entry.model, entry.id))
                await putEntry(tx, { ...later, etag: result.etag }, touched)
            }
            continue
          }
          case 'rebase':
            await putEntry(tx, queued ? { ...again(), etag: result.etag } : again(), touched)
            await saveRow(
              tx,
              entry.model,
              entry.id,
              { etag: result.etag as string, data: result.current as Row },
              touched
            )
            continue
          case 'conflict':
            await putEntry(
              tx,
              {
                ...entry,
                state: 'conflict',
                conflict: queued
                  ? queuedConflictOf(entry, result)
                  : { current: result.current as Row, etag: result.etag as string },
              },
              touched
            )
            await saveRow(
              tx,
              entry.model,
              entry.id,
              { etag: result.etag as string, data: result.current as Row },
              touched
            )
            continue
          case 'dead':
            await bury(tx, entry, 'rejected', result.status, result.errors, touched)
            await saveRow(tx, entry.model, entry.id, server, touched)
            continue
          case 'fatal':
            await putEntry(tx, again(), touched)
            paused = 'precondition_required'
            continue
          case 'pause':
            await putEntry(tx, again(), touched)
            paused ??= 'unauthorized'
            continue
          default:
            await putEntry(tx, again(), touched)
            retry = true
        }
      }
    })
    return { paused, retry }
  }

  // ---------------------------------------------------------------- scheduling

  const localLock = createMutex()
  const locks = options.locks === undefined ? (globalThis.navigator?.locks ?? null) : options.locks
  let running: Promise<void> | null = null
  let queued: Promise<void> | null = null
  let failures = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let started = false
  let closed = false
  /** Every sync begun and not yet settled, for `goOffline()` to wait out. */
  const inFlight = new Set<Promise<void>>()

  function exclusive(task: () => Promise<void>): Promise<void> {
    const done = locks !== null ? locks.request(dbName, () => task()).then(() => undefined) : localLock(task)
    inFlight.add(done)
    // Stryker disable next-line BlockStatement: a settled sync left in the set is waited out at once
    const forget = () => {
      inFlight.delete(done)
    }
    done.then(forget, forget)
    return done
  }

  const runOf = (bounds: Partial<Run> = {}): Run => ({
    full: false,
    through: Infinity,
    sent: 0,
    received: 0,
    ...bounds,
  })

  async function cycle(run: Run) {
    // The stored mode, not this tab's copy of it: another tab may have gone offline unheard.
    const mode = (await read((tx) => tx.get<SyncMode>(META, 'mode'))) ?? 'online'
    // Offline, the first request's guard throws.
    setStatus({ mode })
    setStatus({ syncing: true, error: null })
    reporter = run.onProgress
    try {
      // A push the server is throttling, or failing, still lets the feed come in.
      const pushed = await flush(run).then(
        () => null,
        (error: unknown) => {
          if (error instanceof SyncUnreachableError && status.online) return error
          throw error
        }
      )
      await pull(run)
      if (pushed !== null) throw pushed
      await flush(run)
      failures = 0
      setStatus({ lastSyncedAt: now() })
    } catch (error) {
      // Going offline, or being stopped, is no failure: nothing is retried and no error shows.
      if (error instanceof OfflineModeError || run.signal?.aborted) throw error
      if (error instanceof SyncPausedError) setStatus({ paused: error.reason, error })
      else if (error instanceof SyncUnreachableError) {
        failures += 1
        setStatus({ error })
        if (error.retryAfter !== null) scheduleSync(error.retryAfter * 1000)
        else if (backoff !== undefined) scheduleSync(Math.min(backoff.max, backoff.base * 2 ** (failures - 1)))
      } else {
        setStatus({ error })
        throw error
      }
      if (run.full) throw error
    } finally {
      reporter = undefined
      setProgress(null)
      setStatus({ syncing: false })
      await refreshCounts()
    }
  }

  /** Syncs now: pushes the queue, pulls the feed, pushes again. Resolves when that is done. */
  function sync(): Promise<void> {
    if (closed) return Promise.resolve()
    if (status.mode === 'offline') return Promise.reject(new OfflineModeError())
    if (status.paused !== null) return Promise.resolve()
    // A sync asked for while one runs may have missed what prompted it: one more follows, shared.
    if (running !== null) {
      queued ??= running
        .catch(() => undefined)
        .then(() => {
          queued = null
          return sync()
        })
      return queued
    }
    running = exclusive(() => cycle(runOf())).finally(() => {
      running = null
    })
    return running
  }

  /**
   * Pushes everything queued when it was called and pulls until the feed has nothing more, reporting
   * progress as it goes - before going offline, and on coming back. Writes made while it runs wait for
   * the next sync, so it always ends. Conflicts and dead letters don't fail it: it resolves with their
   * counts. It rejects offline, paused, out of reach, or stopped.
   */
  async function syncFully(fullOptions: SyncFullyOptions = {}): Promise<SyncFullyResult> {
    if (closed) throw new Error('sync: the engine is closed')
    if (status.paused !== null) throw new SyncPausedError(status.paused)
    const through = await read(async (tx) => (await stateOf(tx)).seq)
    await exclusive(() => cycle(runOf({ ...fullOptions, full: true, through })))
    const counts = await pendingCounts()
    return { conflicts: counts.conflicts, dead: counts.dead }
  }

  function afterWrite() {
    if (debounce !== undefined) scheduleSync(debounce)
  }

  function scheduleSync(delay: number) {
    if (!started || closed) return
    clearTimeout(timer)
    timer = setTimeout(() => {
      sync().catch(() => undefined)
    }, delay)
  }

  const unsubscribers: (() => void)[] = []

  /** Starts syncing: now, and on every trigger after. */
  function start() {
    if (started || closed) return
    started = true
    const onTrigger = () => scheduleSync(0)
    const doc = globalThis.document
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('online', onTrigger)
      unsubscribers.push(() => window.removeEventListener('online', onTrigger))
    }
    if (doc !== undefined) {
      const onVisible = () => {
        if (doc.visibilityState === 'visible') onTrigger()
      }
      doc.addEventListener('visibilitychange', onVisible)
      unsubscribers.push(() => doc.removeEventListener('visibilitychange', onVisible))
    }
    if (options.foreground !== undefined) unsubscribers.push(options.foreground(onTrigger))
    if ((interval ?? 0) > 0) {
      const poll = setInterval(() => {
        if (doc === undefined || doc.visibilityState === 'visible') sync().catch(() => undefined)
      }, interval)
      unsubscribers.push(() => clearInterval(poll))
    }
    globalThis.navigator?.storage?.persist?.().catch(() => undefined)
    scheduleSync(0)
  }

  function stop() {
    started = false
    clearTimeout(timer)
    for (const unsubscribe of unsubscribers.splice(0)) unsubscribe()
  }

  async function setMode(mode: SyncMode) {
    await write(async (tx) => {
      await tx.put(META, 'mode', mode)
    })
    setStatus({ mode })
    channel?.postMessage({ mode })
  }

  /**
   * Stops every network call - no pull, no push, no trigger - until `goOnline()`, across restarts and
   * tabs. Reads and writes go on locally, and writes queue. Resolves once no sync is in flight.
   */
  async function goOffline() {
    await setMode('offline')
    clearTimeout(timer)
    await Promise.allSettled([...inFlight])
  }

  /** Lets the triggers sync again. It starts no sync itself: call `syncFully()` for that. */
  async function goOnline() {
    await setMode('online')
  }

  /** Lifts a pause - after a fresh login, or an app update - and syncs. */
  function resume() {
    setStatus({ paused: null, error: null })
    scheduleSync(0)
  }

  function close() {
    stop()
    closed = true
    channel?.close()
    store.close()
  }

  /**
   * Deletes the user's local database - on an explicit logout, never on an expired session. Refuses
   * with `PendingWritesError` while writes are unsent, unless `force`: warn the user, then force.
   */
  async function wipe(wipeOptions: { force?: boolean } = {}) {
    const counts = await pendingCounts()
    const unsent = counts.pending + counts.sending + counts.conflicts + counts.dead
    if (unsent > 0 && !wipeOptions.force) throw new PendingWritesError(unsent)
    close()
    await options.adapter.deleteDatabase(dbName)
  }

  await refreshCounts()

  return {
    resources: resources as ReadonlyMap<string, XSync>,
    get,
    query,
    count,
    create,
    update,
    upsert,
    remove,
    queueUpdate,
    withQueued,
    pendingCounts,
    pendingEntries,
    pendingFor,
    takeTheirs,
    keepMine,
    discardPending,
    deadLetters,
    exportDead,
    retryDead,
    discardDead,
    status: () => status,
    subscribe(listener: (event: SyncEvent) => void) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    subscribeStatus(listener: () => void) {
      statusListeners.add(listener)
      return () => {
        statusListeners.delete(listener)
      }
    },
    progress: () => progress,
    subscribeProgress(listener: () => void) {
      progressListeners.add(listener)
      return () => {
        progressListeners.delete(listener)
      }
    },
    sync,
    syncFully,
    goOffline,
    goOnline,
    start,
    stop,
    resume,
    close,
    wipe,
  }
}
