import { existsSync } from 'fs'
import { copyFile, lstat, mkdir, readFile, readlink, symlink } from 'fs/promises'
import path from 'path'

import type { Platform } from './config'
import type { Context } from './context'

/** Refuses a Node whose major differs from the project's `.nvmrc` or `.node-version`, if it pins a number. */
export async function checkNode(root: string, running: string): Promise<void> {
  for (const name of ['.nvmrc', '.node-version']) {
    const file = path.join(root, name)
    if (!existsSync(file)) continue
    const pinned = /^v?(\d+)/.exec((await readFile(file, 'utf8')).trim())?.[1]
    const major = /^v?(\d+)/.exec(running)?.[1]
    if (pinned !== undefined && pinned !== major) {
      throw new Error(`release: ${name} pins Node ${pinned}, but this is Node ${running}`)
    }
    return
  }
}

/** Fails naming every env name the build needs and lacks. */
export function checkEnv(env: NodeJS.ProcessEnv, names: string[]): void {
  const missing = names.filter((name) => !env[name])
  if (missing.length > 0) throw new Error(`release: the build needs ${missing.join(', ')} set`)
}

/**
 * Copies the files git knows under `root` - tracked and untracked, ignored ones left out - into `into`,
 * so the build never touches the developer's own `ios/`, `android/` or `node_modules`.
 */
export async function scratchCopy(context: Context, root: string, into: string): Promise<void> {
  const { stdout } = await context.run('git', ['ls-files', '-co', '--exclude-standard', '-z'], {
    cwd: root,
    capture: true,
  })
  for (const file of stdout.split('\0').filter(Boolean)) {
    const from = path.join(root, file)
    const stat = await lstat(from).catch(() => null)
    if (stat === null) continue // tracked, deleted in the working tree
    const to = path.join(into, file)
    await mkdir(path.dirname(to), { recursive: true })
    if (stat.isSymbolicLink()) await symlink(await readlink(from), to)
    else await copyFile(from, to)
  }
}

/** `npm ci`, the workspace packages' build when there is one, and a clean native project for `platform`. */
export async function prepare(
  context: Context,
  scratch: string,
  app: string,
  platform: Platform,
  env: NodeJS.ProcessEnv
): Promise<void> {
  await context.run('npm', ['ci'], { cwd: scratch, env })
  const pkg = JSON.parse(await readFile(path.join(scratch, 'package.json'), 'utf8')) as {
    scripts?: Record<string, string>
  }
  if (pkg.scripts?.['build:packages'] !== undefined) {
    await context.run('npm', ['run', 'build:packages'], { cwd: scratch, env })
  }
  await context.run('npx', ['expo', 'prebuild', '--platform', platform, '--clean'], {
    cwd: path.join(scratch, app),
    env,
  })
}
