import { type SyncEngine, type SyncEngineOptions, openSyncEngine } from './engine'
import { createMemoryAdapter } from './memory'
import type { Row } from './protocol'

/** `memoryEngine`'s options: any of `openSyncEngine`'s, each with a default for a test. */
export type MemoryEngineOptions = Partial<SyncEngineOptions>

/** The fetch a `memoryEngine` reaches the server with unless given one: there is no server. */
export const noServer: typeof fetch = () =>
  Promise.reject(new TypeError('memoryEngine: there is no server - pass `fetch` to give it one'))

/**
 * An engine for a test: in memory, not started, with no server, no Web Lock and no other tab. Reads and
 * writes work as in an app, and writes queue. A sync finds the server out of reach at once rather than
 * hanging: `sync()` leaves `status().online` false, and `syncFully()` rejects with `SyncUnreachableError`.
 *
 *     const engine = await memoryEngine<Tables>({ document: openapi })
 *
 * Every option is `openSyncEngine`'s and replaces its default here: `adapter` (`createMemoryAdapter()`),
 * `user` (`'test'`), `baseUrl` (`'http://test'`), `fetch` (`noServer`), `locks` (`null`) and `broadcast`
 * (`false`). A `document` or `resources` is the one thing a test always names.
 */
export function memoryEngine<
  T extends Record<string, Row> = Record<string, Row>,
  Q extends Record<string, Row> = Record<never, never>,
>(options: MemoryEngineOptions = {}): Promise<SyncEngine<T, Q>> {
  return openSyncEngine<T, Q>({
    adapter: createMemoryAdapter(),
    // Stryker disable next-line StringLiteral: equivalent mutant - a fresh memory adapter holds no other user's rows
    user: 'test',
    baseUrl: 'http://test',
    fetch: noServer,
    locks: null,
    broadcast: false,
    ...options,
  })
}
