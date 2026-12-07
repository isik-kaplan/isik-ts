// @vitest-environment jsdom
import { Editor } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'

import { afterEach, describe, expect, it } from 'vitest'

import { exportTiptapSchema } from '../../src/richtext'
import { Variable, isVariableName } from '../../src/richtext/tiptap'

let editor: Editor | undefined

afterEach(() => {
  editor?.destroy()
  editor = undefined
})

const open = (content: unknown) => {
  editor = new Editor({ extensions: [StarterKit, Variable], content: content as never })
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
