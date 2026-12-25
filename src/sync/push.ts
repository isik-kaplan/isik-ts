import { type ConflictReader, readConflict, retryAfterOf } from '../http'
import type { PushEntry, PushResult, Row, XSync } from './protocol'

/** What a push strategy is given to reach the server. */
export interface PushContext {
  fetch: typeof fetch
  /** The URL of a REST path, such as a resource's `path`. */
  url(path: string): string
  /** The URL of a sync route, such as `/push`, under the engine's `syncPath`. */
  syncUrl(path: string): string
  /** The protocol version header, to send with a request to a sync route. */
  protocolHeaders: Record<string, string>
  resources: ReadonlyMap<string, Pick<XSync, 'path' | 'primary_key'> & Partial<XSync>>
}

/**
 * A push's answer: a result for each entry it settled, in entry order. An entry without a result is
 * uncertain - it may or may not have been written - and is sent again under the same key. `refused`
 * is a refusal of the request as a whole: 413, 429, 401, a protocol mismatch.
 */
export interface PushResponse {
  results: PushResult[]
  refused?: { status: number; body: unknown; retryAfter: number | null }
}

/** How the outbox reaches the server. A project may write its own; it throws on a network failure. */
export type PushStrategy = (entries: PushEntry[], context: PushContext) => Promise<PushResponse>

async function bodyOf(response: Response): Promise<unknown> {
  const text = await response.text()
  if (text === '') return undefined
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

async function refusalOf(response: Response): Promise<PushResponse> {
  return {
    results: [],
    refused: { status: response.status, body: await bodyOf(response), retryAfter: retryAfterOf(response) },
  }
}

/** Every entry in one request to the sync route `push`. */
export const batchPush: PushStrategy = async (entries, context) => {
  const response = await context.fetch(context.syncUrl('/push'), {
    method: 'POST',
    headers: { ...context.protocolHeaders, 'Content-Type': 'application/json' },
    body: JSON.stringify({ entries }),
  })
  if (response.status !== 200) return refusalOf(response)
  return { results: ((await bodyOf(response)) as { results: PushResult[] }).results }
}

/** How `createRestPush` reads the server's REST answers. */
export interface RestPushOptions {
  /** How a 412 is read into the server's current row and its token. Default: isik's, `readConflict`. */
  conflictOf?: ConflictReader
}

/**
 * Each entry as its own REST request, one after another, for a server without a sync `push` route. A 429 or a
 * protocol refusal stops the run; what ran before it keeps its results.
 */
export function createRestPush({ conflictOf = readConflict }: RestPushOptions = {}): PushStrategy {
  return (entries, context) => pushEach(entries, context, conflictOf)
}

/** `createRestPush()`: each entry as its own REST request, reading a 412 as isik writes it. */
export const restPush: PushStrategy = createRestPush()

async function pushEach(entries: PushEntry[], context: PushContext, conflictOf: ConflictReader): Promise<PushResponse> {
  const results: PushResult[] = []
  for (const entry of entries) {
    const resource = context.resources.get(entry.model)
    if (resource === undefined) {
      results.push({ key: entry.key, status: 404, errors: { code: 'sync_model_unknown' } })
      continue
    }
    const headers: Record<string, string> = { 'Idempotency-Key': entry.key }
    if (entry.if_match !== undefined) headers['If-Match'] = entry.if_match
    let body: string | undefined
    if (entry.body !== undefined) {
      headers['Content-Type'] = 'application/json'
      body = JSON.stringify(entry.method === 'POST' ? { ...entry.body, [resource.primary_key]: entry.id } : entry.body)
    }
    const path = entry.method === 'POST' ? resource.path : `${resource.path}${entry.id}/`
    const response = await context.fetch(context.url(path), { method: entry.method, headers, body })
    if (response.status === 429) return { ...(await refusalOf(response)), results }
    const payload = await bodyOf(response)
    const result: PushResult = { key: entry.key, status: response.status }
    const etag = response.headers.get('ETag')
    if (etag !== null) result.etag = etag
    if (response.ok) {
      if (payload !== undefined) result.data = payload as Row
    } else if (response.status === 412) {
      const conflict = conflictOf(payload, response)
      if (conflict.current !== undefined) result.current = conflict.current as Row | null
      if (conflict.etag !== null) result.etag = conflict.etag
    } else {
      result.errors = payload
    }
    results.push(result)
  }
  return { results }
}
