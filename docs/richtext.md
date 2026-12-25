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

`createReferenceSearch` also takes `typed` and `typedLimit` (see "Typed texts"), `filterInputs` (see "Filters"), `only` (kinds of the field to offer), `mentions` (how a kind is typed here, by kind,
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

**Typed texts.** A kind can declare texts that become a reference by themselves, such as `ORD-10`. Pass `typed`, and
`typedLimit` with the project's `typed_limit` (100 by default); without `typed` nothing converts:

```ts
typed: (texts, signal) => api.typedReferences({ field, texts, signal }), // POST references/typed/
typedLimit: 100,
```

- A text is asked about once a space, a sign or Enter follows it, and all those of a paste together. Loading a document or
  dropping text converts nothing.
- It has to stand by itself. A letter, a digit, `_`, `-` or `@` next to it makes it part of something longer, as does `.` or
  `,` beside a digit: `ORD-10-5` and `ORD-10@shop.com` stay text. So does anything in code, a link, a web address or an open
  mention.
- It's replaced once the answer comes, if it's still there unchanged and the cursor isn't inside it. When nothing was found,
  or the request failed, it stays text.
- One undo gives the text back (for a paste, all of them), and it's left alone until it's edited. `onResolved` hears each one.

**Filters.** Alt+Down opens one list of every filter's values while the picker is open, and Alt+Up or Escape closes it. Up and
Down move through the values, Left and Right go from filter to filter, and Enter or Tab turns a value on or off and leaves the
list open. Typing closes it; the values stay for as long as the same mention is typed.

- `search.getState().filters` is `{ items: [{ kind, name, value, label }], active }`, null while closed. Whether a value is on
  is in the group's `values`. Give each item `id={referenceFilterId(item)}`, and call `toggleFilter(item)` for a click.
- A boolean's values are `'true'` and `'false'`, with a null `label`: the words are the app's.
- A text filter is one item with a null `value`. Choosing it calls `onFilterInput({ kind, name })` of `ReferencePicker`: focus
  your input there and pass what's typed to `setFilter`. The picker stays open meanwhile, and Escape in the input is yours.
- A filter isik sends no choices for, such as one for a row of a table, isn't in the list. Name it in `filterInputs`
  (`{ person: ['team'] }`) if the app has an input for it, and it works as a text filter does.

Escape goes no further than the picker, so a dialog around the editor stays open. A dialog that listens in the capture phase,
as Radix's does, hears it first: have it check `search.getState().open`.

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
