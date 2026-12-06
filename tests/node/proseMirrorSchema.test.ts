// @vitest-environment node
import fs from 'fs/promises'
import os from 'os'
import path from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { writeProseMirrorSchema } from '../../src/node'
import type { ProseMirrorSchemaSpec } from '../../src/richtext'

const spec: ProseMirrorSchemaSpec = {
  topNode: 'doc',
  nodes: { doc: { content: 'block+' }, paragraph: { content: 'text*', group: 'block' }, text: {} },
  marks: { bold: {} },
}

describe('writeProseMirrorSchema', () => {
  let dir: string
  const file = () => path.join(dir, 'schema', 'tiptap.json')

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'isik-core-'))
    vi.spyOn(process, 'cwd').mockReturnValue(dir)
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    await fs.rm(dir, { recursive: true, force: true })
  })

  it('writes 2-space JSON with a trailing newline, creating the folder, relative to the working directory', async () => {
    expect(await writeProseMirrorSchema(spec, 'schema/tiptap.json')).toBe(true)
    expect(await fs.readFile(file(), 'utf8')).toBe(`${JSON.stringify(spec, null, 2)}\n`)
  })

  it('leaves an unchanged file alone, and passes check', async () => {
    await writeProseMirrorSchema(spec, 'schema/tiptap.json')
    const before = (await fs.stat(file())).mtimeMs
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(await writeProseMirrorSchema(spec, 'schema/tiptap.json')).toBe(false)
    expect(await writeProseMirrorSchema(spec, 'schema/tiptap.json', { check: true })).toBe(false)
    expect((await fs.stat(file())).mtimeMs).toBe(before)
  })

  it('overwrites a changed file', async () => {
    await writeProseMirrorSchema({ ...spec, marks: {} }, 'schema/tiptap.json')
    expect(await writeProseMirrorSchema(spec, 'schema/tiptap.json')).toBe(true)
    expect(JSON.parse(await fs.readFile(file(), 'utf8'))).toEqual(spec)
  })

  describe('with check', () => {
    const check = async (old: string | null, next = spec) => {
      if (old !== null) {
        await fs.mkdir(path.dirname(file()), { recursive: true })
        await fs.writeFile(file(), old)
      }
      const error = await writeProseMirrorSchema(next, 'schema/tiptap.json', { check: true }).catch((e: Error) => e)
      expect(await fs.readFile(file(), 'utf8').catch(() => null)).toBe(old)
      return (error as Error).message
    }

    it('throws for a missing file, writing nothing', async () => {
      expect(await check(null)).toBe('schema/tiptap.json is out of date (missing) - write it again without check')
    })

    it('names what was added, removed, changed and reordered', async () => {
      const old = {
        nodes: { paragraph: { content: 'inline*' }, doc: { content: 'block+' }, quote: {}, text: {} },
        marks: { bold: {}, italic: {} },
      }
      expect(await check(JSON.stringify(old))).toBe(
        'schema/tiptap.json is out of date (topNode, nodes.paragraph changed, nodes.quote removed, nodes reordered, ' +
          'marks.italic removed) - write it again without check'
      )
      const added = { ...spec, nodes: { ...spec.nodes, quote: {} }, marks: { bold: {}, code: {} } }
      expect(await check(JSON.stringify(spec), added)).toContain('(nodes.quote added, marks.code added)')
    })

    it('reports a file that is only formatted differently, or not JSON at all', async () => {
      expect(await check(JSON.stringify(spec))).toContain('(formatting)')
      expect(await check('{')).toContain('(it is not JSON)')
      expect(await check('{"topNode":"doc"}')).toContain(
        '(nodes.doc added, nodes.paragraph added, nodes.text added, marks.bold added)'
      )
    })
  })

  it('rethrows a read error other than a missing file', async () => {
    await fs.mkdir(file(), { recursive: true })
    await expect(writeProseMirrorSchema(spec, 'schema/tiptap.json', { check: true })).rejects.toMatchObject({
      code: 'EISDIR',
    })
  })
})
