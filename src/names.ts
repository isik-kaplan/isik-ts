// Every name this library puts where a browser, a device or a server sees it - headers, the local
// database, the sync routes - and its default. Each is an option; `publicNames` reports which a project
// has left at the default.

export const DEFAULT_SYNC_PROTOCOL_HEADER = 'Sync-Protocol'
export const DEFAULT_SYNC_PATH = '/sync'
export const DEFAULT_CSRF_COOKIE_NAME = 'csrftoken'
export const DEFAULT_CSRF_HEADER_NAME = 'X-CSRFToken'
export const DEFAULT_CORRELATION_HEADER = 'X-Request-Id'

/**
 * The sync engine's default name for a user's database, BroadcastChannel and lock: `sync-<user>`, safe
 * as a file name. Each byte of the user outside `A-Z a-z 0-9 . -` becomes `_` and two hex digits, so two
 * users never share a name.
 */
export function defaultSyncName(user: string): string {
  const bytes = new TextEncoder().encode(user)
  let safe = ''
  for (const byte of bytes) {
    const char = String.fromCharCode(byte)
    safe += /[A-Za-z0-9.-]/.test(char) ? char : `_${byte.toString(16).padStart(2, '0')}`
  }
  return `sync-${safe}`
}

/** One public name: where it is used, its value, and whether that is the default. */
export interface PublicName {
  /** What it names, as `<surface>.<option>`: `sync.protocolHeader`. */
  name: string
  value: string
  default: string
  isDefault: boolean
}

export interface PublicNamesOptions {
  /** The options given to `openSyncEngine`. */
  sync?: { user: string; name?: string; protocolHeader?: string; syncPath?: string }
  /** The options given to `createDjangoFetch`. */
  djangoFetch?: { csrfCookieName?: string; csrfHeaderName?: string; correlationHeader?: string }
  /** The options given to `generateClient`, or the CLI's flags. */
  codegen?: { correlationHeader?: string }
}

function entry(name: string, value: string | undefined, fallback: string): PublicName {
  const actual = value ?? fallback
  return { name, value: actual, default: fallback, isDefault: actual === fallback }
}

/**
 * The public names of each surface given - those a browser, a device or a server sees - with whether
 * each is still at its default. The client's half of isik's `check public_names`: pass the options the
 * app passes, and list or assert on what is left at the default.
 *
 *     publicNames({ sync: engineOptions, djangoFetch: fetchOptions }).filter((n) => n.isDefault)
 */
export function publicNames(options: PublicNamesOptions): PublicName[] {
  const names: PublicName[] = []
  const { sync, djangoFetch, codegen } = options
  if (sync !== undefined) {
    names.push(
      entry('sync.name', sync.name, defaultSyncName(sync.user)),
      entry('sync.protocolHeader', sync.protocolHeader, DEFAULT_SYNC_PROTOCOL_HEADER),
      entry('sync.syncPath', sync.syncPath, DEFAULT_SYNC_PATH)
    )
  }
  if (djangoFetch !== undefined) {
    names.push(
      entry('djangoFetch.csrfCookieName', djangoFetch.csrfCookieName, DEFAULT_CSRF_COOKIE_NAME),
      entry('djangoFetch.csrfHeaderName', djangoFetch.csrfHeaderName, DEFAULT_CSRF_HEADER_NAME),
      entry('djangoFetch.correlationHeader', djangoFetch.correlationHeader, DEFAULT_CORRELATION_HEADER)
    )
  }
  if (codegen !== undefined) {
    names.push(entry('codegen.correlationHeader', codegen.correlationHeader, DEFAULT_CORRELATION_HEADER))
  }
  return names
}
