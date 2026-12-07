# Rich text (`@isikk/core/richtext`)

The client half of isik's `RichTextField`, which stores an editor's raw JSON as `{ format, doc }` and
validates it on the server against a schema file the frontend generates. There are no editor or
renderer components here: those belong to the app.

## The schema file

`exportTiptapSchema(extensions)` turns a Tiptap 3 setup into the JSON the server's prosemirror-py
builds its `Schema` from. It loads `@tiptap/core` (an optional peer) only when called.
`exportProseMirrorSchema(schema)` does the same for any prosemirror-model `Schema`. Both follow these rules:

- Nodes and marks keep the schema's order, because ProseMirror gives that order meaning. Keys inside each spec are sorted so the
  file diffs cleanly.
- `parseDOM` and every function (`toDOM`, `toText`, ...) are dropped; every other JSON value is kept.
- An attr that defaults to `undefined` is written with `default: null`, so the server keeps it optional
  as the editor does. A value JSON can't hold, such as a `Map`, throws a `TypeError` naming where it sits.

Write it from a script your prebuild and pre-commit run. `writeProseMirrorSchema` comes from
`@isikk/core/node`, so the browser entry never imports `fs`:

```ts
// scripts/tiptap-schema.ts - `tsx scripts/tiptap-schema.ts [--check]`
import { writeProseMirrorSchema } from '@isikk/core/node'
import { exportTiptapSchema } from '@isikk/core/richtext'

import { extensions } from '../src/editor/extensions'

await writeProseMirrorSchema(await exportTiptapSchema(extensions), 'schema/tiptap.json', {
  check: process.argv.includes('--check'),
})
```

The file is 2-space JSON with a trailing newline, and it's written only when it changed.
`writeProseMirrorSchema` resolves whether it changed. With `check` it writes nothing and throws when the file is missing
or out of date, naming what drifted, for example `(nodes.image changed, marks.code added)`.

## Values

```ts
import { type RichText, emptyRichText, isRichText, richTextAttachments } from '@isikk/core/richtext'

const value: RichText<'tiptap'> = emptyRichText('tiptap') // { format: 'tiptap', doc: { type: 'doc', content: [{ type: 'paragraph' }] } }
if (isRichText(data, 'tiptap')) editor.commands.setContent(data.doc)

richTextAttachments(value.doc) // the `attachment` attr of every `image` node: ['a1', 7]
richTextAttachments(value.doc, { node: 'figure', attr: 'file' })
```

- `RichText<F>` is `{ format: F; doc: RichTextNode }`, where `F` is `'tiptap'` or `'prosemirror'` and `RichTextNode` is ProseMirror's
  JSON (Tiptap's `JSONContent`). Without `F` it is the union, which narrows on `format`.
- `isRichText(value, format?)` checks the shape: a known format, and a `doc` with a string `type`. It doesn't check the schema; the server does that.
- `richTextAttachments(doc, { node, attr })` returns the ids a document references, distinct and in
  document order. An id is a string or a number.

## Variables (`@isikk/core/richtext/tiptap`)

`Variable` is the Tiptap node for isik's rich-text variables, shared by web and mobile. Each editor
adds its own NodeView or chip on top. It's a subpath of its own because it imports `@tiptap/core`.

```ts
import { Variable, isVariableName } from '@isikk/core/richtext/tiptap'

const extensions = [StarterKit, Variable]
```

- The node is `variable`: an inline, selectable atom in group `inline`. Its attrs `name`, `value` and `source`
  each default to `null`, and all three are in the schema file. isik stores `name` alone and
  `render_json` fills in the other two.
- In HTML it's `<span data-variable="name" data-value="…" data-source="…">`. It shows the value,
  else the source, else `{{name}}`, and reads every attr back. A span whose name isn't an identifier
  isn't read as a variable.
- As text it's the value, else `{{name}}`, as isik's `to_text` and `to_markdown` render it.
- `isVariableName(name)` checks for an identifier, `[A-Za-z_][A-Za-z0-9_]*`, which is what isik requires of a declared name.
