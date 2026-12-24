// @vitest-environment jsdom
import { Editor } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'

import { afterEach, describe, expect, it } from 'vitest'

import { exportTiptapSchema } from '../../src/richtext'
import { Reference, Variable, findReferences, isVariableName } from '../../src/richtext/tiptap'

let editor: Editor | undefined

afterEach(() => {
  editor?.destroy()
  editor = undefined
})

const open = (content: unknown) => {
  editor = new Editor({ extensions: [StarterKit, Variable, Reference], content: content as never })
  return editor
}

const variable = (attrs: Record<string, unknown>) => ({
  type: 'doc',
  content: [
    {
      type: 'paragraph',
      content: [
        { type: 'text', text: 'Dear ' },
        { type: 'variable', attrs },
      ],
    },
  ],
})

describe('Variable in the schema file', () => {
  it('is an inline, selectable atom with name, value and source, each defaulting to null', async () => {
    const spec = await exportTiptapSchema([StarterKit, Variable])
    expect(spec.nodes.variable).toStrictEqual({
      atom: true,
      attrs: { name: { default: null }, source: { default: null }, value: { default: null } },
      group: 'inline',
      inline: true,
      selectable: true,
    })
  })
})

describe('Variable as HTML', () => {
  it('renders every attr as a data attribute, showing the value', () => {
    const html = open(variable({ name: 'client', value: 'Acme', source: 'Contract.client' })).getHTML()
    expect(html).toBe(
      '<p>Dear <span data-variable="client" data-value="Acme" data-source="Contract.client">Acme</span></p>'
    )
  })

  it('shows the source without a value, and {{name}} without either', () => {
    expect(open(variable({ name: 'client', source: 'Contract.client' })).getHTML()).toBe(
      '<p>Dear <span data-variable="client" data-source="Contract.client">Contract.client</span></p>'
    )
    editor?.destroy()
    expect(open(variable({ name: 'client' })).getHTML()).toBe(
      '<p>Dear <span data-variable="client">{{client}}</span></p>'
    )
  })

  it('reads every attr back from the data attributes', () => {
    const html = '<p><span data-variable="client" data-value="Acme" data-source="Contract.client">x</span></p>'
    expect(open(html).getJSON().content?.[0].content).toEqual([
      { type: 'variable', attrs: { name: 'client', value: 'Acme', source: 'Contract.client' } },
    ])
  })

  it('reads a missing attr as null, and skips a span whose name is not an identifier', () => {
    expect(open('<p><span data-variable="a_1">x</span></p>').getJSON().content?.[0].content).toEqual([
      { type: 'variable', attrs: { name: 'a_1', value: null, source: null } },
    ])
    editor?.destroy()
    expect(open('<p><span data-variable="1a">x</span></p>').getJSON().content?.[0].content).toEqual([
      { type: 'text', text: 'x' },
    ])
  })
})

describe('Variable as text', () => {
  it('is its value, else {{name}}', () => {
    expect(open(variable({ name: 'client', value: 'Acme', source: 's' })).getText()).toBe('Dear Acme')
    editor?.destroy()
    expect(open(variable({ name: 'client', source: 's' })).getText()).toBe('Dear {{client}}')
  })
})

describe('isVariableName', () => {
  it('accepts an identifier only', () => {
    for (const name of ['a', '_', 'A_1', '_x9']) expect(isVariableName(name), name).toBe(true)
    for (const name of ['', '1a', 'a-b', 'a b', 'é', 'a\n', ' a', null, 1])
      expect(isVariableName(name), String(name)).toBe(false)
  })
})

const ann = { kind: 'person', id: '1', show: 'name', text: 'Ann' }
const refer = (...attrs: Array<Partial<typeof ann>>) => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: attrs.map((each) => ({ type: 'reference', attrs: { ...ann, ...each } })) }],
})
const inline = () => editor?.getJSON().content?.[0].content

describe('Reference in the schema file', () => {
  it('is an inline, selectable atom that has to say what it points at and how', async () => {
    const spec = await exportTiptapSchema([StarterKit, Reference])
    expect(spec.nodes.reference).toStrictEqual({
      atom: true,
      attrs: { id: {}, kind: {}, show: {}, text: { default: '' } },
      group: 'inline',
      inline: true,
      selectable: true,
    })
  })
})

describe('Reference as HTML and text', () => {
  const html = '<p><span data-reference="person" data-id="1" data-show="name">Ann</span></p>'

  it('goes to HTML and back whole', () => {
    expect(open(refer({})).getHTML()).toBe(html)
    editor?.destroy()
    open(html)
    expect(inline()).toEqual([{ type: 'reference', attrs: ann }])
  })

  it('is its text', () => {
    expect(open(refer({}, { text: '' })).getText()).toBe('Ann')
  })

  it('is plain text without a kind, an id or a show', () => {
    for (const missing of [' data-id="1"', ' data-show="name"', '="person"']) {
      open(html.replace(missing, ''))
      expect(inline(), missing).toEqual([{ type: 'text', text: 'Ann' }])
      editor?.destroy()
    }
  })
})

describe('setReferenceShow', () => {
  const email = { key: 'email', text: 'ann@a.com' }
  const changed = { type: 'reference', attrs: { ...ann, show: 'email', text: 'ann@a.com' } }

  it('changes the one at a position, or the selected one, keeping its marks', () => {
    open(refer({}, { id: '2' }))
    editor?.chain().selectAll().setBold().run()
    expect(editor?.commands.setReferenceShow(email, 1)).toBe(true)
    editor?.commands.setNodeSelection(2)
    expect(editor?.commands.setReferenceShow(email)).toBe(true)
    const marks = [{ type: 'bold' }]
    expect(inline()).toEqual([
      { ...changed, marks },
      { type: 'reference', attrs: { ...changed.attrs, id: '2' }, marks },
    ])
  })

  it('does nothing elsewhere, or when only asked whether it can', () => {
    open(refer({}))
    expect(editor?.can().setReferenceShow(email, 1)).toBe(true)
    expect(editor?.commands.setReferenceShow(email, 0)).toBe(false)
    expect(editor?.commands.setReferenceShow(email, 2)).toBe(false)
    expect(inline()).toEqual([{ type: 'reference', attrs: ann }])
  })
})

describe('findReferences', () => {
  it('gives each node and its place by kind and id, and by show when given', () => {
    const { doc } = open(refer({}, { show: 'email' }, { id: '2' }, { kind: 'page' }, {})).state
    expect(findReferences(doc, { kind: 'person', id: '1' }).map(({ pos }) => pos)).toEqual([1, 2, 5])
    const [found] = findReferences(doc, { kind: 'person', id: '1', show: 'email' })
    expect(found).toEqual({ node: doc.nodeAt(2), pos: 2 })
    expect(findReferences(doc, { kind: 'person', id: '1', show: 'x' })).toEqual([])
  })

  it('looks only at references', () => {
    const { doc } = open(variable({ name: 'client' })).state
    expect(findReferences(doc, { kind: undefined as never, id: undefined as never })).toEqual([])
  })
})
