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

## References

A reference points at something in the app (a person, a document) from inside a text. isik stores its kind, id, how
it's shown and its last known text; where it leads comes beside the document, so nobody gets an address they may not
see. Three subpaths:

| Subpath                           | For                                         | Peers                        |
| --------------------------------- | ------------------------------------------- | ---------------------------- |
| `@isikk/core/richtext/references` | showing one, and the search behind a picker | none; works in React Native  |
| `@isikk/core/richtext/tiptap`     | the `Reference` node                        | `@tiptap/core`               |
| `@isikk/core/richtext/picker`     | typing one in an editor                     | `@tiptap/core`, `@tiptap/pm` |

### Showing one

```ts
import { displayReference } from '@isikk/core/richtext/references'

// node.attrs is { kind, id, show, text }; `references` is the list isik sends beside the document.
const { text, href } = displayReference(node.attrs, references, { baseUrl: 'https://app.example.com' })
```

- `text` is the resolved text, else the node's own. `href` is null when there's nowhere safe to go: nothing was
  resolved, the reader may not see the target (`hidden`), or the address isn't http(s) or a path of the site.
- `baseUrl` goes before a path. A mobile app needs it; a site doesn't.
- `findReference(references, attrs)` gives the resolved entry itself, and `referenceHref(href, baseUrl)` checks an address alone.

### The node (`@isikk/core/richtext/tiptap`)

- `Reference` is `reference`: an inline, selectable atom in group `inline`. In the schema file `kind`, `id` and `show`
  are required, and `text` defaults to `''`. In HTML it's
  `<span data-reference="kind" data-id="…" data-show="…">text</span>`, and as text it's `text`.
- `editor.commands.setReferenceShow({ key, text }, pos?)` shows the reference at `pos`, by default the selected one,
  another way.
- `findReferences(editor.state.doc, { kind, id, show? })` gives every such node with its position. An item of a refused
  save (`ReferenceRefusal`) goes in as it is, to point at what was refused.

### Typing one (`@isikk/core/richtext/picker`)

`createReferenceSearch` holds what the picker shows, `ReferencePicker` handles the typing, and drawing it is the app's.
Make one search for each editor.

```tsx
import { ReferencePicker } from '@isikk/core/richtext/picker'
import { createReferenceSearch, referenceOptionId } from '@isikk/core/richtext/references'
import { Reference } from '@isikk/core/richtext/tiptap'

const search = createReferenceSearch({
  kinds: () => api.referenceKinds({ field }),
  search: ({ query, kinds, cursor, filters, signal }) =>
    api.searchReferences({ field, q: query, kinds, cursor, filters, signal }),
  target: (kind, id) => api.reference({ field, kind, id }),
})

const extensions = [
  StarterKit,
  Reference,
  ReferencePicker.configure({
    search,
    onAsking: setAsking, // null once it ends
    onResolved: (reference) => setReferences((all) => [...all, reference]),
  }),
]

const state = useSyncExternalStore(search.subscribe, search.getState, search.getState)
```

isik's address takes each filter as `<kind>.<name>=value`, repeated for several values.

`createReferenceSearch` also takes `only` (kinds of the field to offer), `mentions` (how a kind is typed here, by kind,
in place of what the server declares), `debounce` (200 ms) and `minLength` (0 letters).

**What opens it.** Each kind's `mentions`, from the kinds endpoint. The last opening typed wins, and the longest where
several start alike. A one-sign opening doesn't open right after a letter or a digit, so an email address stays one; after
Chinese, Japanese, Thai and other scripts without spaces it does. A space right after the opening closes the picker, so
`# ` still makes a heading and `- ` a list. It never opens in code, on text that was already there, or for `{{`,
which is the variables'. It ends by itself when a query of several words finds nothing.

**Keys.** Up and Down go round the options, Enter or Tab puts the active one in with its kind's first show, and Escape
closes. The forward arrow (Right, or Left in right-to-left text) opens the ways to show the active option, and the other
closes them. None of them act during an IME composition.

**Closings.** Typing a kind's closing (`[[Ann]]`) takes the only loaded option that matches, or the one the writer moved to
with the arrows if it matches; letter case and spaces at the ends don't count. Without a match it stays text, and with
several the picker stays open. When the search hasn't answered yet the text is replaced once it does, if it's still unchanged.
A name holding another kind's opening (`[[Unit #4]]` where `#` opens one too) asks for that other kind.

**Undo.** Putting one in is an undo step of its own, so undo gives back what was typed.

**`onAsking`** gives `{ query, clientRect(), insert(target?), dismiss() }`. Call `insert({ kind, id, show? })` for a click, on
`mousedown` with its default prevented so the editor keeps focus. Clicks elsewhere don't close it; call `dismiss` for those.

**The state** (`search.getState()`):

- `groups`, one for each kind asked for: `results`, `next` (null when there's no more), `shows`, `filters`, `values`,
  `status` (`idle`, `loading`, `ready` or `failed`), `error`, and `stale` while its results are for an earlier query.
  Show `failed` with a retry, not as "nothing found".
- `active` and `activeId`, for `aria-activedescendant`: give each option `id={referenceOptionId(kind, id)}`, and each way to
  show it `referenceOptionId(kind, id, show)`.
- `shows`, once open: `items` with `text` and `href`, null until the target answers, and the `active` index.

`loadMore(kind)`, `retry(kind)`, `setFilter(kind, name, values)` and `activate({ kind, id, show? })` are for its buttons and
pointer. Use `mousemove` for `activate`, as a list opening under a still pointer fires `mouseenter`.

**The kinds** load when the editor opens. They depend on who is signed in: make a new search, or call `search.load()`, when
the account changes, and call it again when `kindsStatus` is `failed`, as until then no opening does anything.
