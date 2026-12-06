// @vitest-environment node
import { getSchema } from '@tiptap/core'
import Image from '@tiptap/extension-image'
import { Schema } from '@tiptap/pm/model'
import StarterKit from '@tiptap/starter-kit'

import { describe, expect, it } from 'vitest'

import {
  type RichText,
  emptyRichText,
  exportProseMirrorSchema,
  exportTiptapSchema,
  isRichText,
  richTextAttachments,
} from '../../src/richtext'

const extensions = [StarterKit, Image]

describe('exportTiptapSchema', () => {
  it('keeps the schema order of nodes and marks, the top node, and no DOM or functions', async () => {
    const spec = await exportTiptapSchema(extensions)
    const schema = getSchema(extensions)
    const names = (map: { forEach: (f: (name: string) => void) => void }) => {
      const out: string[] = []
      map.forEach((name) => out.push(name))
      return out
    }
    expect(spec.topNode).toBe('doc')
    expect(Object.keys(spec.nodes)).toEqual(names(schema.spec.nodes))
    expect(Object.keys(spec.marks)).toEqual(names(schema.spec.marks))
    const text = JSON.stringify(spec)
    expect(text).not.toMatch(/parseDOM|toDOM|toText/)
    expect(spec.nodes.hardBreak).toEqual({
      group: 'inline',
      inline: true,
      linebreakReplacement: true,
      selectable: false,
    })
  })

  it('gives an attr defaulting to undefined a null default, so it stays optional', async () => {
    const spec = await exportTiptapSchema(extensions)
    expect(spec.nodes.image.attrs).toMatchObject({ src: { default: null }, alt: { default: null } })
    const rebuilt = new Schema(spec as never)
    expect(() => rebuilt.nodeFromJSON({ type: 'image' }).check()).not.toThrow()
  })

  it('round-trips: the exported spec builds a schema that checks what the editor writes', async () => {
    const rebuilt = new Schema((await exportTiptapSchema(extensions)) as never)
    const doc = {
      type: 'doc',
      content: [
        { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Terms' }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'b', marks: [{ type: 'bold' }] }, { type: 'hardBreak' }] },
      ],
    }
    expect(() => rebuilt.nodeFromJSON(doc).check()).not.toThrow()
    expect(() => rebuilt.nodeFromJSON({ type: 'doc', content: [{ type: 'text', text: 'x' }] }).check()).toThrow()
  })
})

describe('exportProseMirrorSchema', () => {
  const ordered = (entries: Array<[string, unknown]>) => ({
    forEach: (f: (name: string, spec: any) => void) => entries.forEach(([name, spec]) => f(name, spec)),
  })

  it('sorts keys inside each spec, deeply, and drops undefined', () => {
    const spec = exportProseMirrorSchema({
      spec: {
        nodes: ordered([
          ['doc', { group: undefined, content: 'block+' }],
          ['note', { z: 1, attrs: { b: { validate: 'string', default: 'x' }, a: {} }, a: [{ y: 1, x: 2 }] }],
          ['text', {}],
        ]),
        marks: ordered([]),
      },
    })
    expect(spec).toEqual({
      nodes: {
        doc: { content: 'block+' },
        note: { a: [{ x: 2, y: 1 }], attrs: { b: { default: 'x', validate: 'string' }, a: {} }, z: 1 },
        text: {},
      },
      marks: {},
    })
    expect(Object.keys(spec)).toEqual(['nodes', 'marks'])
    expect(JSON.stringify(spec.nodes.note)).toBe(
      '{"a":[{"x":2,"y":1}],"attrs":{"a":{},"b":{"default":"x","validate":"string"}},"z":1}'
    )
  })

  it('gives an attr defaulting to undefined a null default, leaving its other keys', () => {
    const spec = exportProseMirrorSchema({
      spec: {
        nodes: ordered([['n', { attrs: { a: { default: undefined, validate: 'string' } }, group: undefined }]]),
        marks: ordered([]),
      },
    })
    expect(spec.nodes.n).toStrictEqual({ attrs: { a: { default: null, validate: 'string' } } })
  })

  it('keeps an attr without a default required, and leaves non-object attrs alone', () => {
    const spec = exportProseMirrorSchema({
      spec: {
        nodes: ordered([
          ['n', { attrs: { id: {}, odd: 5 } }],
          ['m', { attrs: 'x' }],
        ]),
        marks: ordered([]),
      },
    })
    expect(spec.nodes).toEqual({ n: { attrs: { id: {}, odd: 5 } }, m: { attrs: 'x' } })
  })

  it('refuses a value JSON cannot hold, naming where it is', () => {
    const schema = { spec: { nodes: ordered([['n', { extra: [new Map()] }]]), marks: ordered([]) } }
    expect(() => exportProseMirrorSchema(schema)).toThrow(
      new TypeError('exportProseMirrorSchema: nodes.n.extra[0] is not JSON - a Map')
    )
    const mark = { spec: { nodes: ordered([]), marks: ordered([['m', { at: new Date(0) }]]) } }
    expect(() => exportProseMirrorSchema(mark)).toThrow('marks.m.at is not JSON - a Date')
    const bare = { spec: { nodes: ordered([['n', { extra: Object.create(null) }]]), marks: ordered([]) } }
    expect(exportProseMirrorSchema(bare).nodes.n).toEqual({ extra: {} })
  })
})

describe('RichText', () => {
  it('makes an empty document of each format that the schema accepts', async () => {
    const rebuilt = new Schema((await exportTiptapSchema(extensions)) as never)
    expect(emptyRichText('tiptap')).toEqual({
      format: 'tiptap',
      doc: { type: 'doc', content: [{ type: 'paragraph' }] },
    })
    expect(emptyRichText('prosemirror').format).toBe('prosemirror')
    expect(() => rebuilt.nodeFromJSON(emptyRichText('tiptap').doc).check()).not.toThrow()
  })

  it('tells a stored value apart by shape and format', () => {
    const value: unknown = { format: 'prosemirror', doc: { type: 'doc' } }
    expect(isRichText(value)).toBe(true)
    expect(isRichText(emptyRichText('tiptap'))).toBe(true)
    expect(isRichText(value, 'prosemirror')).toBe(true)
    expect(isRichText(value, 'tiptap')).toBe(false)
    if (isRichText(value, 'prosemirror')) {
      const narrowed: RichText<'prosemirror'> = value
      expect(narrowed.doc.type).toBe('doc')
    }
    for (const bad of [
      null,
      'x',
      [],
      { format: 'lexical', doc: { type: 'doc' } },
      { format: 'tiptap' },
      { format: 'tiptap', doc: null },
      { format: 'tiptap', doc: [] },
      { format: 'tiptap', doc: {} },
      { format: 'tiptap', doc: { type: 1 } },
    ]) {
      expect(isRichText(bad), JSON.stringify(bad)).toBe(false)
    }
  })
})

describe('richTextAttachments', () => {
  const doc = {
    type: 'doc',
    content: [
      { type: 'image', attrs: { attachment: 'a1' } },
      {
        type: 'paragraph',
        content: [
          { type: 'image', attrs: { attachment: 7 } },
          { type: 'image', attrs: { attachment: 'a1' } },
          { type: 'image', attrs: { attachment: null } },
          { type: 'image' },
          { type: 'figure', attrs: { attachment: 'f1', file: 'f2' } },
        ],
      },
    ],
  }

  it('lists the ids of image nodes, distinct and in document order', () => {
    expect(richTextAttachments(doc)).toEqual(['a1', 7])
  })

  it('reads the node and attr the project names', () => {
    expect(richTextAttachments(doc, { node: 'figure', attr: 'file' })).toEqual(['f2'])
    expect(richTextAttachments(doc, { node: 'figure' })).toEqual(['f1'])
    expect(richTextAttachments({ type: 'image', attrs: { attachment: 'top' } })).toEqual(['top'])
  })
})
