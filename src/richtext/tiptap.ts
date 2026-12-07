// The Tiptap extensions isik's RichTextField shares between web and mobile. A subpath of its own, as it
// imports `@tiptap/core`; `@isikk/core/richtext` itself needs no Tiptap.
import { Node } from '@tiptap/core'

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
