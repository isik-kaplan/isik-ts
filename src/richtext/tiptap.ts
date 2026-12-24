// The Tiptap extensions isik's RichTextField shares between web and mobile. A subpath of its own, as it
// imports `@tiptap/core`; `@isikk/core/richtext` itself needs no Tiptap.
import { Node } from '@tiptap/core'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'

import type { ReferenceTarget } from './references'

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    reference: {
      /** Shows the reference at `pos`, by default the selected one, another way. False when there's none. */
      setReferenceShow: (shown: { key: string; text: string }, pos?: number) => ReturnType
    }
  }
}

/** Whether `name` can name a variable: an identifier, as isik requires of a declared one. */
export function isVariableName(name: unknown): name is string {
  return typeof name === 'string' && /^[A-Za-z_][A-Za-z0-9_]*$/.test(name)
}

const fromData = (key: string) => ({
  default: null,
  parseHTML: (element: HTMLElement) => element.getAttribute(`data-${key}`),
  // A null attr renders no data- attribute: ProseMirror leaves null attributes out.
  renderHTML: (attributes: Record<string, unknown>) => ({
    [`data-${key}`]: attributes[key === 'variable' ? 'name' : key],
  }),
})

/**
 * A rich-text variable: an inline atom whose `name` isik stores, and whose `value` and `source` its
 * `render_json` fills in. HTML is `<span data-variable="name" data-value="…" data-source="…">`, showing
 * the value, else the source, else `{{name}}`. An editor adds its own NodeView or chip on top.
 */
export const Variable = Node.create({
  name: 'variable',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,

  addAttributes() {
    return { name: fromData('variable'), value: fromData('value'), source: fromData('source') }
  },

  parseHTML() {
    return [
      {
        tag: 'span[data-variable]',
        getAttrs: (element) => (isVariableName(element.getAttribute('data-variable')) ? null : false),
      },
    ]
  },

  renderHTML({ node, HTMLAttributes }) {
    const { value, source, name } = node.attrs
    return ['span', HTMLAttributes, value ?? source ?? `{{${name}}}`]
  },

  // As isik's to_text and to_markdown: the value, else `{{name}}`.
  renderText({ node }) {
    return node.attrs.value ?? `{{${node.attrs.name}}}`
  },
})

const requiredData = (attr: string, key: string) => ({
  isRequired: true,
  parseHTML: (element: HTMLElement) => element.getAttribute(`data-${key}`),
  renderHTML: (attributes: Record<string, unknown>) => ({ [`data-${key}`]: attributes[attr] }),
})

/**
 * A reference to something in the app: an inline atom storing what it points at, how it is shown, and its
 * last known text. HTML is `<span data-reference="kind" data-id="…" data-show="…">text</span>`. Where it
 * leads is never in the document: isik sends that beside it, and `displayReference` reads it. An editor
 * adds its own NodeView or chip on top.
 */
export const Reference = Node.create({
  name: 'reference',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,

  addAttributes() {
    return {
      kind: requiredData('kind', 'reference'),
      id: requiredData('id', 'id'),
      show: requiredData('show', 'show'),
      text: { default: '', parseHTML: (element) => element.textContent, rendered: false },
    }
  },

  parseHTML() {
    return [
      {
        tag: 'span[data-reference]',
        getAttrs: (element) =>
          ['reference', 'id', 'show'].every((key) => element.getAttribute(`data-${key}`)) ? null : false,
      },
    ]
  },

  renderHTML({ node, HTMLAttributes }) {
    return ['span', HTMLAttributes, node.attrs.text]
  },

  renderText({ node }) {
    return node.attrs.text
  },

  addCommands() {
    return {
      setReferenceShow:
        ({ key, text }, pos) =>
        ({ tr }) => {
          const at = pos ?? tr.selection.from
          const node = tr.doc.nodeAt(at)
          if (node?.type.name !== 'reference') return false
          tr.setNodeMarkup(at, undefined, { ...node.attrs, show: key, text }, node.marks)
          return true
        },
    }
  },
})

/**
 * Where a document refers to `kind` and `id`, and with `show` only where it shows it that way: each node
 * and its position, in document order. It takes an item of a refused save as it is.
 */
export function findReferences(
  doc: ProseMirrorNode,
  { kind, id, show }: Omit<ReferenceTarget, 'show'> & { show?: string }
): Array<{ node: ProseMirrorNode; pos: number }> {
  const found: Array<{ node: ProseMirrorNode; pos: number }> = []
  doc.descendants((node, pos) => {
    const { attrs, type } = node
    if (type.name !== 'reference' || attrs.kind !== kind || attrs.id !== id) return
    if (show === undefined || attrs.show === show) found.push({ node, pos })
  })
  return found
}
