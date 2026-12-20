import { spawn } from 'child_process'
import { homedir } from 'os'

export interface RunOptions {
  cwd?: string
  env?: NodeJS.ProcessEnv
  /** Collect the output instead of showing it. */
  capture?: boolean
}

export interface Output {
  stdout: string
  stderr: string
}

/** Runs a command; rejects when it exits non-zero. Output is empty unless captured. */
export type Run = (command: string, args: string[], options?: RunOptions) => Promise<Output>

/** What a release reaches the world through, so a test can stand in for each. */
export interface Context {
  run: Run
  fetch: typeof fetch
  log: (line: string) => void
  sleep: (ms: number) => Promise<void>
  env: NodeJS.ProcessEnv
  home: string
  platform: NodeJS.Platform
  /** Registers a cleanup, run last-registered first by `cleanUp`, on success, failure or interruption. */
  defer: (step: () => Promise<unknown>) => void
  cleanUp: () => Promise<void>
  /** A value never shown in a log line. */
  secret: (value: string) => void
}

/** Starts a cleanup stack, and a masker over `log`. Shared by the real context and tests'. */
export function cleanups(log: (line: string) => void): Pick<Context, 'defer' | 'cleanUp' | 'secret' | 'log'> {
  const steps: Array<() => Promise<unknown>> = []
  // Stryker disable next-line ArrayDeclaration: an entry here would only mask its own text
  const secrets: string[] = []
  return {
    defer: (step) => {
      steps.push(step)
    },
    async cleanUp() {
      for (let step = steps.pop(); step; step = steps.pop()) {
        await step().catch((error: unknown) => log(`cleanup failed: ${String(error)}`))
      }
    },
    secret: (value) => {
      if (value !== '') secrets.push(value)
    },
    log: (line) => log(secrets.reduce((masked, value) => masked.split(value).join('***'), line)),
  }
}

/** Shell-quotes an argument for a log line. */
export const quoted = (arg: string) => (/^[\w@%+=:,./-]+$/.test(arg) ? arg : `'${arg.replace(/'/g, `'\\''`)}'`)

/** The real thing: child processes, the network, the console. */
export function systemContext(): Context {
  const context: Context = {
    ...cleanups((line) => process.stderr.write(`${line}\n`)),
    fetch: globalThis.fetch,
    sleep: async (ms) => await new Promise((resolve) => setTimeout(resolve, ms)),
    env: process.env,
    home: homedir(),
    platform: process.platform,
    run: async (command, args, options = {}) => {
      context.log(`$ ${[command, ...args].map(quoted).join(' ')}`)
      return await new Promise<Output>((resolve, reject) => {
        const child = spawn(command, args, {
          cwd: options.cwd,
          env: options.env ?? process.env,
          // Stryker disable next-line StringLiteral: inherited output goes to the terminal, which a test cannot read
          stdio: options.capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
        })
        let stdout = ''
        let stderr = ''
        child.stdout?.on('data', (chunk: Buffer) => (stdout += chunk.toString()))
        child.stderr?.on('data', (chunk: Buffer) => (stderr += chunk.toString()))
        child.on('error', reject)
        child.on('close', (code) => {
          if (code === 0) resolve({ stdout, stderr })
          else
            reject(
              new Error(
                `${[command, ...args.slice(0, 1)].join(' ')} exited with ${code}${stderr ? `:\n${stderr.trim()}` : ''}`
              )
            )
        })
      })
    },
  }
  return context
}
