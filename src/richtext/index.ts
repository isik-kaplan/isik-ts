// Rich text as isik's RichTextField stores it - `{ format, doc }`, with `doc` the editor's raw JSON -
// and the schema file the server validates it against. No editor and no renderer: those are the app's.

/** The editors a RichTextField stores. Both keep ProseMirror's JSON: Tiptap's, or plain ProseMirror's. */
export type RichTextFormat = 'tiptap' | 'prosemirror'

/** A ProseMirror document as JSON: `editor.getJSON()`, or `node.toJSON()`. Tiptap's `JSONContent`. */
export interface RichTextNode {
  type?: string
  attrs?: Record<string, any>
  content?: RichTextNode[]
  marks?: Array<{ type: string; attrs?: Record<string, any>; [key: string]: any }>
  text?: string
  [key: string]: any
}

/** A RichTextField's value: which editor wrote it, and the document. */
export type RichText<F extends RichTextFormat = RichTextFormat> = { [K in F]: { format: K; doc: RichTextNode } }[F]

const FORMATS: readonly RichTextFormat[] = ['tiptap', 'prosemirror']

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** Whether `value` has a RichTextField's shape - of `format`, when given. It checks the shape, not the schema. */
export function isRichText<F extends RichTextFormat = RichTextFormat>(
  value: unknown,
  format?: F
): value is RichText<F> {
  if (!isObject(value) || !isObject(value.doc) || typeof value.doc.type !== 'string') return false
  return format === undefined ? FORMATS.includes(value.format as RichTextFormat) : value.format === format
}

/** An empty document of `format`: a `doc` holding one empty paragraph, as an empty editor gives. */
export function emptyRichText<F extends RichTextFormat>(format: F): RichText<F> {
  return { format, doc: { type: 'doc', content: [{ type: 'paragraph' }] } } as RichText<F>
}

/**
 * The attachment ids a document references, distinct and in document order: the `attr` of every `node`
 * node (default the `attachment` attr of `image`). An id is a string or a number; a node without one is
 * skipped.
 */
export function richTextAttachments(
  doc: RichTextNode,
  { node = 'image', attr = 'attachment' }: { node?: string; attr?: string } = {}
): Array<string | number> {
  const ids = new Set<string | number>()
  const walk = (current: RichTextNode) => {
    const id: unknown = current.type === node ? current.attrs?.[attr] : undefined
    if (typeof id === 'string' || typeof id === 'number') ids.add(id)
    current.content?.forEach(walk)
  }
  walk(doc)
  return [...ids]
}

/** A schema file: what the server's prosemirror-py builds its `Schema` from. */
export interface ProseMirrorSchemaSpec {
  topNode?: string
  nodes: Record<string, Record<string, unknown>>
  marks: Record<string, Record<string, unknown>>
}

/** What `exportProseMirrorSchema` reads of a prosemirror-model `Schema`: its spec's ordered maps. */
export interface ProseMirrorSchemaLike {
  spec: {
    topNode?: string
    nodes: { forEach: (f: (name: string, spec: any) => void) => void }
    marks: { forEach: (f: (name: string, spec: any) => void) => void }
  }
}

function plain(value: unknown, where: string): unknown {
  if (Array.isArray(value)) return value.map((item, index) => plain(item, `${where}[${index}]`))
  if (isObject(value)) {
    if (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) {
      throw new TypeError(`exportProseMirrorSchema: ${where} is not JSON - a ${value.constructor.name}`)
    }
    const out: Record<string, unknown> = {}
    for (const key of Object.keys(value).sort()) {
      const item = value[key]
      if (item !== undefined && typeof item !== 'function') out[key] = plain(item, `${where}.${key}`)
    }
    return out
  }
  return value
}

function specOf(spec: Record<string, unknown>, where: string): Record<string, unknown> {
  const kept: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(spec)) {
    // Parse rules hold strings as well as functions, so they go by name; toDOM goes as a function.
    if (key === 'parseDOM') continue
    if (key !== 'attrs' || !isObject(value)) kept[key] = value
    else {
      // An attr whose default is `undefined` still has a default; JSON would drop it and make it required.
      kept.attrs = Object.fromEntries(
        Object.entries(value).map(([name, attr]) => [
          name,
          isObject(attr) && 'default' in attr && attr.default === undefined ? { ...attr, default: null } : attr,
        ])
      )
    }
  }
  return plain(kept, where) as Record<string, unknown>
}

/**
 * A prosemirror-model `Schema` as the JSON file the server validates against. Nodes and marks keep the
 * schema's order, which means something to ProseMirror; keys inside each are sorted, so the file diffs
 * cleanly. The DOM parts and every function are dropped, and an attr defaulting to `undefined` defaults
 * to `null`, so it stays optional.
 */
export function exportProseMirrorSchema(schema: ProseMirrorSchemaLike): ProseMirrorSchemaSpec {
  const out: ProseMirrorSchemaSpec = { nodes: {}, marks: {} }
  if (schema.spec.topNode !== undefined) out.topNode = schema.spec.topNode
  schema.spec.nodes.forEach((name, spec) => (out.nodes[name] = specOf(spec, `nodes.${name}`)))
  schema.spec.marks.forEach((name, spec) => (out.marks[name] = specOf(spec, `marks.${name}`)))
  return out
}

/**
 * The schema of Tiptap `extensions` as the server's schema file - `exportProseMirrorSchema` of
 * `getSchema(extensions)`. Needs `@tiptap/core`, loaded only when this is called.
 */
export async function exportTiptapSchema(extensions: unknown[]): Promise<ProseMirrorSchemaSpec> {
  const { getSchema } = await import('@tiptap/core')
  return exportProseMirrorSchema(getSchema(extensions as Parameters<typeof getSchema>[0]))
}
