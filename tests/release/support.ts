import { execFileSync } from 'child_process'
import { generateKeyPairSync } from 'crypto'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import path from 'path'
import { vi } from 'vitest'

import { type Context, type Output, type RunOptions, cleanups } from '../../src/release/context'

export interface Call {
  command: string
  args: string[]
  options: RunOptions
}

type Handler = (call: Call) => Output | Partial<Output> | Promise<Output | Partial<Output>> | void

/** A context whose commands answer from handlers and whose fetch answers from routes, recording both. */
export function fake(overrides: Partial<Context> = {}) {
  const lines: string[] = []
  const calls: Call[] = []
  const handlers: Array<[string, Handler]> = []
  const requests: Array<{ method: string; url: string; body: unknown; headers: Record<string, string> }> = []
  const routes: Array<[string, (body: unknown) => { status?: number; json?: unknown; text?: string }]> = []
  const context: Context = {
    ...cleanups((line) => lines.push(line)),
    run: async (command, args, options = {}) => {
      const call = { command, args, options }
      calls.push(call)
      const key = [command, ...args].join(' ')
      const handler = handlers.find(([prefix]) => key.startsWith(prefix))?.[1]
      const output = (await handler?.(call)) ?? {}
      return { stdout: '', stderr: '', ...output }
    },
    fetch: (async (url: string, init: RequestInit = {}) => {
      const method = init.method ?? 'GET'
      const body = typeof init.body === 'string' ? init.body : init.body
      const headers = (init.headers ?? {}) as Record<string, string>
      requests.push({ method, url, body, headers })
      const route = routes.find(([prefix]) => `${method} ${url}`.startsWith(prefix))
      if (!route) throw new Error(`no route for ${method} ${url}`)
      const answer = route[1](body)
      const text = answer.text ?? (answer.json === undefined ? '' : JSON.stringify(answer.json))
      return new Response(text === '' ? null : text, { status: answer.status ?? 200 })
    }) as typeof fetch,
    sleep: vi.fn(async () => {}),
    env: {},
    home: mkdtempSync(path.join(tmpdir(), 'isikk-home-')),
    platform: 'darwin',
    ...overrides,
  }
  return {
    context,
    lines,
    calls,
    requests,
    /** Answers commands whose `command args` start with `prefix`; the latest match wins. */
    on: (prefix: string, handler: Handler) => handlers.unshift([prefix, handler]),
    /** Answers requests whose `METHOD url` starts with `prefix`; the first match wins. */
    route: (prefix: string, answer: (body: unknown) => { status?: number; json?: unknown; text?: string }) =>
      routes.push([prefix, answer]),
    commands: () => calls.map((call) => [call.command, ...call.args].join(' ')),
  }
}

/** A temp folder with `files` written into it. */
export function folder(files: Record<string, string> = {}): string {
  const root = mkdtempSync(path.join(tmpdir(), 'isikk-release-test-'))
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, name)), { recursive: true })
    writeFileSync(path.join(root, name), content)
  }
  return root
}

export const ecKey = () =>
  generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()

/** A self-signed RSA key and certificate, as PEM. */
export function certificate(): { key: string; cert: string } {
  const dir = folder()
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-subj',
      '/CN=Apple Distribution: Test (TEAM1)',
      '-days',
      '1',
      '-keyout',
      path.join(dir, 'key.pem'),
      '-out',
      path.join(dir, 'cert.pem'),
    ],
    { stdio: 'ignore' }
  )
  return {
    key: readFileSync(path.join(dir, 'key.pem'), 'utf8'),
    cert: readFileSync(path.join(dir, 'cert.pem'), 'utf8'),
  }
}
