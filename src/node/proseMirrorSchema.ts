import fs from 'fs/promises'
import path from 'path'

import type { ProseMirrorSchemaSpec } from '../richtext'

/** The file's text: 2-space JSON and a trailing newline, so it diffs cleanly. */
const render = (spec: ProseMirrorSchemaSpec) => `${JSON.stringify(spec, null, 2)}\n`

async function current(file: string): Promise<string | null> {
  try {
    return await fs.readFile(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

function drift(old: string, spec: ProseMirrorSchemaSpec): string {
  let before: Partial<ProseMirrorSchemaSpec>
  try {
    before = JSON.parse(old) as Partial<ProseMirrorSchemaSpec>
  } catch {
    return 'it is not JSON'
  }
  const changes: string[] = []
  if (before.topNode !== spec.topNode) changes.push('topNode')
  for (const kind of ['nodes', 'marks'] as const) {
    const was = before[kind] ?? {}
    const is = spec[kind]
    for (const name of Object.keys(is)) {
      if (!(name in was)) changes.push(`${kind}.${name} added`)
      else if (JSON.stringify(was[name]) !== JSON.stringify(is[name])) changes.push(`${kind}.${name} changed`)
    }
    for (const name of Object.keys(was)) if (!(name in is)) changes.push(`${kind}.${name} removed`)
    const order = (names: string[]) => names.filter((name) => name in was && name in is).join()
    if (order(Object.keys(was)) !== order(Object.keys(is))) changes.push(`${kind} reordered`)
  }
  return changes.length > 0 ? changes.join(', ') : 'formatting'
}

/**
 * Writes a schema from `exportTiptapSchema` or `exportProseMirrorSchema` to `filename` (relative to the
 * working directory), only when it changed. With `check`, writes nothing and throws when the file is
 * missing or differs, naming what changed - for CI and pre-commit. Resolves whether the file changed.
 *
 *     const spec = await exportTiptapSchema(extensions)
 *     await writeProseMirrorSchema(spec, 'schema/tiptap.json', { check: process.argv.includes('--check') })
 */
export async function writeProseMirrorSchema(
  spec: ProseMirrorSchemaSpec,
  filename: string,
  { check = false }: { check?: boolean } = {}
): Promise<boolean> {
  const file = path.resolve(process.cwd(), filename)
  const text = render(spec)
  const old = await current(file)
  if (old === text) return false
  if (check) {
    throw new Error(
      `${filename} is out of date (${old === null ? 'missing' : drift(old, spec)}) - write it again without check`
    )
  }
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(file, text)
  return true
}
