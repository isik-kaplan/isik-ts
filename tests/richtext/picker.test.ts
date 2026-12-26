// @vitest-environment jsdom
import { Editor, type EditorOptions, type Extensions } from '@tiptap/core'
import { closeHistory } from '@tiptap/pm/history'
import StarterKit from '@tiptap/starter-kit'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { type ReferenceAsking, ReferencePicker, matchMention } from '../../src/richtext/picker'
import {
  type ReferenceGroup,
  type ReferenceKind,
  type ReferenceMention,
  type ReferenceSearchOptions,
  createReferenceSearch,
} from '../../src/richtext/references'
import { Reference, Variable } from '../../src/richtext/tiptap'

const kind = (name: string, ...mentions: Array<[string, string?]>): ReferenceKind => ({
  kind: name,
  label: name,
  mentions: mentions.map(([opens, closes = null]): ReferenceMention => ({ opens, closes })),
  shows: [
    { key: 'name', label: 'Name' },
    { key: 'email', label: 'Email' },
  ],
  filters: [],
})

describe('matchMention', () => {
  const at = kind('person', ['@'])
  const wiki = kind('page', ['[[', ']]'])
  const match = (text: string, ...kinds: ReferenceKind[]) => {
    const found = matchMention(text, kinds.length > 0 ? kinds : [at, wiki])
    return found && [found.from, found.opens, found.query]
  }

  it('takes the last opening, and what follows it as the query, spaces included', () => {
    expect(match('@')).toEqual([0, '@', ''])
    expect(match('hi @ann smi')).toEqual([3, '@', 'ann smi'])
    expect(match('@ann and @bob')).toEqual([9, '@', 'bob'])
    expect(match('nothing')).toBeNull()
    expect(match('')).toBeNull()
  })

  it("doesn't open before a space", () => {
    expect(match('@ ann')).toBeNull()
    expect(match('[[ ann')).toBeNull()
    expect(match('@ann @ b')).toEqual([0, '@', 'ann @ b'])
  })

  it('keeps a one-sign opening out of words and numbers, where words have spaces', () => {
    for (const text of ['ann@b', 'é@b', 'e\u0301@b', '5@b', '한@b', 'क\u093f@b', '\u0e51@b']) {
      expect(match(text), text).toBeNull()
    }
    for (const text of ['.@b', '_@b', '田@b', 'ひ@b', 'カ@b', 'ก@b', '\u0e01\u0e34@b', '\ufffc@b']) {
      expect(match(text)?.[2], text).toBe('b')
    }
    for (const text of ['ㄅ@b', 'ກ@b', 'ក@b', 'က@b', 'ཀ@b']) expect(match(text)?.[2], text).toBe('b')
    expect(match('田a@b')).toBeNull()
    expect(match('5田@b')?.[2]).toBe('b')
  })

  it('opens two signs or more anywhere, and counts signs, not halves of one', () => {
    expect(match('ann[[b')).toEqual([3, '[[', 'b'])
    expect(match('ann😀b', kind('x', ['😀']))).toBeNull()
  })

  it('takes the longest of openings that start alike', () => {
    const one = kind('one', ['['])
    expect(match('[a', one, wiki)).toEqual([0, '[', 'a'])
    expect(match('[[a', one, wiki)).toEqual([0, '[[', 'a'])
    expect(match('[[a', wiki, one)).toEqual([0, '[[', 'a'])
  })

  it('leaves two braces to the variables', () => {
    expect(match('{{na', kind('x', ['{']))).toBeNull()
    expect(match('{na', kind('x', ['{']))).toEqual([0, '{', 'na'])
    expect(match('@ann {{na')).toBeNull()
  })

  it("doesn't reach over a node", () => {
    expect(match('@an\ufffcn')).toBeNull()
  })

  it('asks for every kind sharing the opening, once each', () => {
    const both = matchMention('@a', [at, wiki, kind('team', ['@'], ['@']), kind('project', ['#'], ['@'])])
    expect(both).toEqual({ from: 0, opens: '@', query: 'a', kinds: ['person', 'team', 'project'], closed: [] })
  })

  it('leaves a closing, whole or begun, out of the query', () => {
    expect(matchMention('[[Ann]', [wiki])).toMatchObject({ query: 'Ann', kinds: ['page'], closed: [] })
    expect(matchMention('x [[Ann]]', [wiki])).toEqual({
      ...{ from: 2, opens: '[[', query: 'Ann', kinds: ['page'], closed: ['page'] },
    })
    const long = kind('long', ['<', '/end>'])
    expect(matchMention('<Ann/en', [long])).toMatchObject({ query: 'Ann', closed: [] })
    expect(matchMention('<Ann/end>', [long])).toMatchObject({ query: 'Ann', closed: ['long'] })
  })

  it('is over once closed, and closes nothing when empty', () => {
    expect(match('[[Ann]] and')).toBeNull()
    expect(match('[[Ann]]]]')).toBeNull()
    expect(match('[[]]')).toBeNull()
  })

  it('goes on for the kinds without that closing', () => {
    const open = kind('open', ['[['])
    expect(matchMention('[[Ann]]', [open, wiki])).toMatchObject({ kinds: ['open', 'page'], closed: ['page'] })
    expect(matchMention('[[Ann]] and', [open, wiki])).toMatchObject({
      ...{ query: 'Ann]] and', kinds: ['open'], closed: [] },
    })
  })
})

const PEOPLE = [
  { id: '1', text: 'Ann' },
  { id: '2', text: 'Bob' },
  { id: '3', text: 'Bob' },
  { id: '4', text: 'Ann Smith' },
]

// jsdom lays nothing out, and ProseMirror asks a range where it is before it scrolls to it.
Object.assign(Range.prototype, { getClientRects: () => [], getBoundingClientRect: () => new DOMRect() })

let editor: Editor | undefined

afterEach(() => {
  editor?.destroy()
  editor = undefined
  vi.restoreAllMocks()
})

const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

interface Setup {
  kinds?: ReferenceKind[]
  content?: unknown
  search?: Partial<ReferenceSearchOptions>
  extensions?: Extensions
  options?: Partial<EditorOptions>
  onFilterInput?: (filter: { kind: string; name: string }) => void
}

/** An editor with the picker, whose search finds the PEOPLE holding the query unless told otherwise. */
async function setUp({ kinds, content = '<p></p>', search: searching, extensions = [], options, ...more }: Setup = {}) {
  const fetching = vi.fn(async ({ query }: { query: string }): Promise<{ groups: ReferenceGroup[] }> => {
    const results = PEOPLE.filter(({ text }) => text.toLowerCase().includes(query.trim().toLowerCase()))
    return { groups: [{ kind: 'person', label: '', shows: [], results, next: null }] }
  })
  const target = vi.fn(async (_kind: string, id: string) => ({
    shows: [
      { key: 'name', label: 'Name', text: `Full ${id}`, href: `/people/${id}` },
      { key: 'email', label: 'Email', text: `${id}@a.com`, href: null },
    ],
  }))
  const search = createReferenceSearch({
    kinds: async () => kinds ?? [kind('person', ['@'], ['[[', ']]'])],
    search: fetching,
    target,
    debounce: 0,
    ...searching,
  })
  const askings: Array<ReferenceAsking | null> = []
  const onResolved = vi.fn()
  const made = new Editor({
    element: document.body.appendChild(document.createElement('div')),
    extensions: [
      StarterKit.configure({ trailingNode: false }),
      Variable,
      Reference,
      ReferencePicker.configure({ search, onAsking: (asking) => askings.push(asking), onResolved, ...more }),
      ...extensions,
    ],
    content: content as never,
    parseOptions: { preserveWhitespace: 'full' },
    ...options,
  })
  editor = made
  await tick()
  if (!options) made.commands.focus('end')

  /** Types as a keyboard does: a sign at a time, the editor's own rules first. */
  const type = (text: string) => {
    for (const sign of text) {
      const { view } = made
      const { from, to } = view.state.selection
      if (!view.someProp('handleTextInput', (handle) => handle(view, from, to, sign, () => view.state.tr))) {
        view.dispatch(view.state.tr.insertText(sign))
      }
    }
  }
  const press = (key: string, init: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent('keydown', { key, ...init })
    return made.view.someProp('handleKeyDown', (handle) => handle(made.view, event)) === true
  }
  const erase = (count = 1) => {
    const { from } = made.state.selection
    made.view.dispatch(made.state.tr.delete(from - count, from))
  }
  const asking = () => askings[askings.length - 1] ?? null
  const inline = () => made.getJSON().content?.[0].content ?? []
  return { editor: made, search, fetching, target, askings, asking, onResolved, type, press, erase, inline }
}

const reference = (id: string, text: string, show = 'name') => ({
  type: 'reference',
  attrs: { kind: 'person', id, show, text },
})

describe('ReferencePicker: asking', () => {
  it('asks where the opening is typed, searches what follows, and ends when it is gone', async () => {
    const { type, erase, asking, askings, search } = await setUp()
    type('hi ')
    expect(askings).toEqual([])
    type('@a')
    expect(asking()?.query).toBe('a')
    expect(search.getState()).toMatchObject({ open: true, query: 'a' })
    await tick()
    expect(search.getState().groups[0].results.map(({ id }) => id)).toEqual(['1', '4'])
    erase(2)
    expect(asking()).toBeNull()
    expect(search.getState().open).toBe(false)
  })

  it('tells once for each change', async () => {
    const { editor, type, askings } = await setUp()
    type('@a')
    expect(askings.map((each) => each?.query)).toEqual(['', 'a'])
    editor.view.dispatch(editor.state.tr.setMeta('anything', true))
    editor.view.dispatch(editor.state.tr.insert(editor.state.doc.content.size, editor.schema.nodes.paragraph.create()))
    expect(askings).toHaveLength(2)
  })

  it('hears a letter replaced inside the mention', async () => {
    const { editor, type, asking } = await setUp()
    type('@ann')
    editor.view.dispatch(editor.state.tr.insertText('e', 2, 3))
    expect(asking()?.query).toBe('enn')
  })

  it('asks for nothing when the editor opens at the end of old text', async () => {
    const { askings, editor, search } = await setUp({ content: '<p>@ann</p>', options: { autofocus: 'end' } })
    await search.load()
    expect(editor.state.selection.from).toBe(5)
    expect(askings).toEqual([])
  })

  it('follows the cursor inside the mention, and ends when it leaves', async () => {
    const { editor, type, asking } = await setUp()
    type('x @ann')
    editor.commands.setTextSelection(5)
    expect(asking()?.query).toBe('a')
    editor.commands.setTextSelection(2)
    expect(asking()).toBeNull()
    editor.commands.setTextSelection(7)
    expect(asking()).toBeNull()
    type('a')
    expect(asking()?.query).toBe('anna')
    editor.commands.setTextSelection({ from: 4, to: 6 })
    expect(asking()).toBeNull()
  })

  it('goes on when text goes in or out before it', async () => {
    const { editor, type, asking, askings } = await setUp({ content: '<p>one</p>' })
    type(' @ann smith')
    editor.view.dispatch(editor.state.tr.insertText('more ', 1))
    expect(asking()?.query).toBe('ann smith')
    expect(askings).not.toContain(null)
    editor.view.dispatch(editor.state.tr.delete(1, 6))
    expect(askings).not.toContain(null)
  })

  it('asks for nothing when the cursor is put into old text, or types on after a sentence', async () => {
    const { editor, type, askings } = await setUp({ content: '<p>issue #5 was @ann</p><p>#5 is done</p>' })
    editor.commands.setTextSelection(17)
    editor.view.dispatch(editor.state.tr)
    expect(editor.state.selection.$from.nodeBefore?.text).toBe('issue #5 was @an')
    expect(askings).toEqual([])
    const wide = await setUp({ content: '<p>#5 is done</p>', kinds: [kind('person', ['#'])] })
    wide.type('x')
    expect(wide.askings).toEqual([])
    type('a')
    expect(askings).toHaveLength(1)
  })

  it("asks for nothing when somebody else's change arrives, or undo brings the text back", async () => {
    const { editor, type, askings } = await setUp({ content: '<p>@ann</p><p>x</p>' })
    editor.commands.setTextSelection(5)
    editor.view.dispatch(editor.state.tr.insertText('y', 8))
    expect(askings).toEqual([])
    editor.commands.setTextSelection(8)
    type(' @')
    editor.view.dispatch(closeHistory(editor.state.tr))
    editor.commands.deleteRange({ from: 9, to: 10 })
    expect(askings[askings.length - 1]).toBeNull()
    const { length } = askings
    editor.commands.undo()
    expect(editor.getText()).toContain(' @')
    expect(askings).toHaveLength(length)
  })

  it('counts a change at the cursor that was only part of one', async () => {
    const { editor, asking } = await setUp()
    editor.view.dispatch(editor.state.tr.insertText('@a').insertText('hey ', 1))
    expect(asking()?.query).toBe('a')
  })

  it('reads an opening typed before the kinds came', async () => {
    let answer: (kinds: ReferenceKind[]) => void = () => {}
    const { type, asking, search } = await setUp({
      search: { kinds: () => new Promise((resolve) => (answer = resolve)) },
    })
    type('@an')
    expect(asking()).toBeNull()
    answer([kind('person', ['@'])])
    await tick()
    expect(asking()?.query).toBe('an')
    const loading = search.load()
    expect(asking()).toBeNull()
    answer([])
    await loading
  })

  it("isn't open in code, over a node, or where the editor is read-only", async () => {
    const { editor, type, askings } = await setUp({ content: '<pre><code>x </code></pre>' })
    type('@a')
    expect(askings).toEqual([])
    editor.commands.setContent('<p><code>x</code></p>')
    editor.commands.focus('end')
    type(' @a')
    expect(editor.getHTML()).toBe('<p><code>x @a</code></p>')
    expect(askings).toEqual([])
    editor.commands.setContent('<p>@<span data-variable="v">x</span></p>')
    editor.commands.focus('end')
    type('a')
    expect(askings).toEqual([])
    editor.commands.setContent('<p></p>')
    editor.commands.focus('end')
    type('@')
    expect(askings).toHaveLength(1)
    editor.setEditable(false)
    editor.view.dispatch(editor.state.tr)
    expect(askings[1]).toBeNull()
  })

  it('finds its place after nodes and line breaks', async () => {
    const { type, press, inline } = await setUp({
      content: '<p>a<span data-variable="v">x</span><br>b </p>',
    })
    type('@ann')
    await tick()
    expect(press('Enter')).toBe(true)
    expect(inline().map(({ type }) => type)).toEqual(['text', 'variable', 'hardBreak', 'text', 'reference'])
  })

  it('stops once a sentence that goes on finds nothing, and asks again when it is shortened', async () => {
    const { type, erase, asking, fetching } = await setUp()
    type('@zzz')
    await tick()
    expect(asking()?.query).toBe('zzz')
    type(' q')
    await tick()
    expect(asking()).toBeNull()
    const { length } = fetching.mock.calls
    type('rst')
    await tick()
    expect(asking()).toBeNull()
    expect(fetching).toHaveBeenCalledTimes(length)
    erase(5)
    expect(asking()?.query).toBe('zzz')
  })

  it("doesn't stop while filtered, failed, or with something found", async () => {
    const empty = { groups: [] }
    const search = vi.fn(async () => empty as { groups: ReferenceGroup[] })
    const { type, asking, search: state } = await setUp({ search: { search } })
    type('@')
    state.setFilter('person', 'team', ['1'])
    type('a b')
    await tick()
    expect(asking()?.query).toBe('a b')
    search.mockRejectedValueOnce(new Error('down'))
    state.setFilter('person', 'team', [])
    await tick()
    expect(asking()?.query).toBe('a b')
    const found = await setUp({ kinds: [kind('page', ['@']), kind('person', ['@'])] })
    found.type('@ann s')
    await tick()
    expect(found.asking()?.query).toBe('ann s')
  })
})

describe("ReferencePicker: the editor's own rules", () => {
  const rules: Array<[string, string]> = [
    ['#', 'heading'],
    ['-', 'bulletList'],
    ['+', 'bulletList'],
    ['*', 'bulletList'],
    ['>', 'blockquote'],
    ['1.', 'orderedList'],
  ]
  for (const [opens, node] of rules) {
    it(`"${opens} " still becomes a ${node}`, async () => {
      const { editor, type, askings, asking } = await setUp({ kinds: [kind('person', [opens])] })
      type(opens)
      expect(asking()?.query).toBe('')
      type(' ')
      expect(askings).toHaveLength(2)
      expect(asking()).toBeNull()
      expect(editor.getJSON().content?.[0].type).toBe(node)
    })
  }

  it('leaves **bold** and `code` alone', async () => {
    const { editor, type } = await setUp()
    type('**bold** `code`')
    expect(editor.getHTML()).toBe('<p><strong>bold</strong> <code>code</code></p>')
  })
})

describe('ReferencePicker: keys', () => {
  it('goes through the options and puts one in with Enter or Tab', async () => {
    for (const key of ['Enter', 'Tab']) {
      const { editor, type, press, inline, askings, asking } = await setUp()
      type('hi @')
      await tick()
      for (const arrow of ['ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowUp']) expect(press(arrow)).toBe(true)
      expect(press(key)).toBe(true)
      expect(inline()).toEqual([{ type: 'text', text: 'hi ' }, reference('3', 'Bob')])
      expect(asking()).toBeNull()
      expect(askings.filter((each) => each === null)).toHaveLength(1)
      expect(editor.state.selection.from).toBe(5)
      editor.destroy()
    }
  })

  it('leaves the keys to the editor when nothing is asked or found', async () => {
    const { type, press, editor } = await setUp()
    for (const key of ['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Escape']) expect(press(key), key).toBe(false)
    type('@zzz')
    await tick()
    for (const key of ['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'a']) expect(press(key), key).toBe(false)
    expect(press('Enter')).toBe(true)
    expect(editor.getJSON().content).toHaveLength(2)
  })

  it('leaves them during a composition and with a modifier', async () => {
    const { type, press, editor } = await setUp()
    type('@')
    await tick()
    for (const init of [{ shiftKey: true }, { ctrlKey: true }, { altKey: true }, { metaKey: true }]) {
      expect(press('ArrowDown', init)).toBe(false)
    }
    expect(press('ArrowDown', { isComposing: true })).toBe(false)
    vi.spyOn(editor.view, 'composing', 'get').mockReturnValue(true)
    expect(press('ArrowDown')).toBe(false)
  })

  it('holds Enter while the options drawn are for an earlier query', async () => {
    const { type, press, editor } = await setUp()
    type('@')
    await tick()
    type('b')
    expect(press('Enter')).toBe(true)
    expect(editor.getText()).toBe('@b')
    await tick()
    expect(press('Enter')).toBe(true)
    expect(editor.getText()).toBe('Bob')
  })

  it('closes with Escape until the opening is typed again', async () => {
    const { type, press, erase, asking } = await setUp()
    type('@a')
    expect(press('Escape')).toBe(true)
    expect(asking()).toBeNull()
    type('nn')
    expect(asking()).toBeNull()
    erase(2)
    expect(asking()).toBeNull()
    erase(2)
    type('@')
    expect(asking()?.query).toBe('')
    press('Escape')
    type('a @b')
    expect(asking()?.query).toBe('b')
  })

  it('stays closed when text goes in before it', async () => {
    const { editor, type, press, asking } = await setUp()
    type('@a')
    press('Escape')
    editor.view.dispatch(editor.state.tr.insertText('hey ', 1))
    type('n')
    expect(asking()).toBeNull()
  })

  it('opens and closes the shows with the arrows, by the direction of the text', async () => {
    const { editor, type, press, search, inline } = await setUp()
    type('@')
    await tick()
    expect(press('ArrowLeft')).toBe(false)
    expect(press('ArrowRight')).toBe(true)
    expect(search.getState().shows).not.toBeNull()
    expect(press('ArrowLeft')).toBe(true)
    expect(search.getState().shows).toBeNull()
    ;(editor.view.dom.firstElementChild as HTMLElement).style.direction = 'rtl'
    expect(press('ArrowRight')).toBe(false)
    expect(press('ArrowLeft')).toBe(true)
    await tick()
    press('ArrowDown')
    press('Enter')
    expect(inline()).toEqual([reference('1', '1@a.com', 'email')])
  })

  it('reads the direction with the cursor inside the mention too', async () => {
    const { editor, press, type, search } = await setUp()
    type('@ann')
    editor.commands.setTextSelection(3)
    await tick()
    ;(editor.view.dom.firstElementChild as HTMLElement).style.direction = 'rtl'
    expect(press('ArrowRight')).toBe(false)
    expect(press('ArrowLeft')).toBe(true)
    expect(search.getState().shows).not.toBeNull()
  })
})

describe('ReferencePicker: the filters', () => {
  const filtered = (): ReferenceKind => ({
    ...kind('person', ['@']),
    filters: [
      { name: 'active', label: 'Active', type: 'boolean', multiple: false, choices: null },
      { name: 'city', label: 'City', type: 'text', multiple: false, choices: null },
      { name: 'old', label: 'Old', type: 'boolean', multiple: false, choices: null },
    ],
  })
  const open = async () => {
    const onFilterInput = vi.fn()
    const all = await setUp({ kinds: [filtered()], onFilterInput })
    all.type('@a')
    await tick()
    return { ...all, onFilterInput }
  }

  it('opens them with Alt and Down, and closes them with Alt and Up', async () => {
    const { press, search, askings } = await open()
    const { length } = askings
    expect(press('ArrowUp', { altKey: true })).toBe(false)
    expect(press('ArrowDown', { altKey: true })).toBe(true)
    expect(search.getState().filters?.active).toBe(0)
    expect(press('x', { altKey: true })).toBe(false)
    expect(press('Enter', { altKey: true })).toBe(false)
    expect(press('ArrowUp', { altKey: true })).toBe(true)
    expect(search.getState().filters).toBeNull()
    expect(askings).toHaveLength(length)
  })

  it('leaves the key alone without a mention, without filters, or with another key held', async () => {
    const { press, erase } = await open()
    for (const held of ['shiftKey', 'ctrlKey', 'metaKey']) {
      expect(press('ArrowDown', { altKey: true, [held]: true }), held).toBe(false)
    }
    erase(2)
    expect(press('ArrowDown', { altKey: true })).toBe(false)
    const plain = await setUp()
    plain.type('@a')
    expect(plain.press('ArrowDown', { altKey: true })).toBe(false)
  })

  it('moves, turns a value on and stays open', async () => {
    const { press, search, text } = await open().then((all) => ({ ...all, text: () => all.editor.getText() }))
    press('ArrowDown', { altKey: true })
    press('ArrowDown')
    for (const [key, values] of [
      ['Enter', { active: ['false'] }],
      ['Tab', {}],
    ] as const) {
      expect(press(key)).toBe(true)
      expect(search.getState().groups[0].values).toEqual(values)
    }
    expect(search.getState().filters?.active).toBe(1)
    expect(text()).toBe('@a')
  })

  it('goes to the next filter with the forward arrow, whichever way the text runs', async () => {
    const { editor, press, search } = await open()
    const at = () => search.getState().filters?.active
    press('ArrowDown', { altKey: true })
    press('ArrowDown')
    expect(press('ArrowRight')).toBe(true)
    expect(at()).toBe(2)
    expect(press('ArrowLeft')).toBe(true)
    expect(at()).toBe(0)
    ;(editor.view.dom.firstElementChild as HTMLElement).style.direction = 'rtl'
    press('ArrowLeft')
    expect(at()).toBe(2)
    press('ArrowRight')
    expect(at()).toBe(0)
  })

  it('tells the app when a filter with an input is chosen, and stays open while that has the focus', async () => {
    const { editor, press, search, asking, onFilterInput } = await open()
    press('ArrowDown', { altKey: true })
    press('Enter')
    expect(onFilterInput).not.toHaveBeenCalled()
    press('ArrowRight')
    expect(press('Enter')).toBe(true)
    expect(onFilterInput.mock.calls).toEqual([[{ kind: 'person', name: 'city' }]])
    // The editor takes the focus a frame late, and would take it back from the input.
    await vi.waitFor(() => expect(editor.view.hasFocus()).toBe(true))
    const input = document.body.appendChild(document.createElement('input'))
    input.focus()
    await tick()
    expect(editor.view.hasFocus()).toBe(false)
    search.setFilter('person', 'city', ['Rome'])
    await tick()
    expect(search.getState()).toMatchObject({ open: true, groups: [{ values: { city: ['Rome'] } }] })
    expect(asking()?.insert({ kind: 'person', id: '1' })).toBe(true)
    input.remove()
  })

  it('needs no listener for that', async () => {
    const { type, press, search } = await setUp({ kinds: [filtered()] })
    type('@a')
    press('ArrowDown', { altKey: true })
    press('ArrowRight')
    expect(press('Enter')).toBe(true)
    expect(search.getState().filters?.active).toBe(2)
  })

  it('closes them with Escape, then the picker, and tells nothing around the editor of either', async () => {
    const { editor, search, asking, press } = await open()
    const outside = vi.fn()
    document.body.addEventListener('keydown', outside)
    const escape = () =>
      editor.view.dom.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    press('ArrowDown', { altKey: true })
    expect(escape()).toBe(false)
    expect(search.getState()).toMatchObject({ open: true, filters: null })
    expect(escape()).toBe(false)
    expect(asking()).toBeNull()
    expect(outside).not.toHaveBeenCalled()
    escape()
    expect(outside).toHaveBeenCalledTimes(1)
    document.body.removeEventListener('keydown', outside)
  })
})

describe('ReferencePicker: putting one in', () => {
  it('puts in what a click names, focusing the editor', async () => {
    const { editor, type, asking, inline } = await setUp()
    type('@')
    await tick()
    editor.view.dom.blur()
    expect(asking()?.insert({ kind: 'person', id: 'gone' })).toBe(false)
    const stale = asking()
    expect(stale?.insert({ kind: 'person', id: '2', show: 'email' })).toBe(true)
    expect(document.activeElement).toBe(editor.view.dom)
    expect(inline()).toEqual([reference('2', 'Bob', 'email')])
    expect(stale?.insert()).toBe(false)
  })

  it('can be dismissed by the app', async () => {
    const { editor, type, asking } = await setUp()
    type('@a')
    const open = asking()
    open?.dismiss()
    open?.dismiss()
    expect(asking()).toBeNull()
    expect(editor.getText()).toBe('@a')
  })

  it('says where the mention is, now', async () => {
    const { editor, type, asking } = await setUp()
    const rect = { left: 1, right: 1, top: 2, bottom: 3 }
    const coords = vi.spyOn(editor.view, 'coordsAtPos').mockReturnValue(rect)
    type('x @a')
    const at = asking()
    expect(at?.clientRect()).toBe(rect)
    expect(coords).toHaveBeenLastCalledWith(3)
    editor.view.dispatch(editor.state.tr.insertText('hey ', 1))
    at?.clientRect()
    expect(coords).toHaveBeenLastCalledWith(7)
    at?.dismiss()
    at?.clientRect()
    expect(coords).toHaveBeenLastCalledWith(3)
  })

  it('keeps the marks of what was typed', async () => {
    const { editor, type, press } = await setUp({ content: '<p><strong>Dear </strong></p>' })
    type('@bob')
    await tick()
    press('Enter')
    const html = '<span data-reference="person" data-id="2" data-show="name">Bob</span>'
    expect(editor.getHTML()).toBe(`<p><strong>Dear ${html}</strong></p>`)
  })

  it('then fills in the text as shown, outside the undo steps, and tells where it leads', async () => {
    const { editor, type, press, inline, onResolved } = await setUp()
    type('x @ann')
    await tick()
    press('Enter')
    type('!')
    expect(inline()[1]).toEqual(reference('1', 'Ann'))
    await tick()
    expect(inline()).toEqual([{ type: 'text', text: 'x ' }, reference('1', 'Full 1'), { type: 'text', text: '!' }])
    const resolved = { kind: 'person', id: '1', show: 'name', text: 'Full 1', href: '/people/1', hidden: false }
    expect(onResolved.mock.calls).toEqual([[resolved]])
    editor.commands.undo()
    expect(inline()).toHaveLength(2)
    editor.commands.undo()
    expect(editor.getText()).toBe('x @ann')
  })

  it('fills in the text without an undo step for it', async () => {
    const { editor, type, press } = await setUp()
    type('@ann')
    await tick()
    press('Enter')
    await tick()
    expect(editor.getText()).toBe('Full 1')
    editor.commands.undo()
    expect(editor.getText()).toBe('@ann')
  })

  it("doesn't take the marks of the text before it", async () => {
    const { editor, type, press } = await setUp({ content: '<p><strong>Dear</strong></p>' })
    editor.commands.unsetBold()
    type('[[bob')
    await tick()
    press('Enter')
    expect(editor.getHTML()).toMatch(/^<p><strong>Dear<\/strong><span /)
  })

  it('fills in only the nodes still reading as they were put in', async () => {
    const old = { type: 'doc', content: [{ type: 'paragraph', content: [reference('1', 'Annie')] }] }
    const { type, press, inline } = await setUp({ content: old })
    type(' @ann')
    await tick()
    press('Enter')
    await tick()
    expect(inline()).toEqual([reference('1', 'Annie'), { type: 'text', text: ' ' }, reference('1', 'Full 1')])
  })

  it('keeps marks when it fills in the text', async () => {
    const { editor, type, press } = await setUp({ content: '<p><strong>Dear </strong></p>' })
    type('@bob')
    await tick()
    press('Enter')
    await tick()
    expect(editor.getHTML()).toContain('Full 2</span></strong>')
  })

  it("stays as it is when the target can't be fetched, or the editor is gone", async () => {
    const failing = vi.fn(() => Promise.reject(new Error('down')))
    const { type, press, inline, onResolved } = await setUp({ search: { target: failing } })
    type('@ann')
    await tick()
    press('Enter')
    await tick()
    expect(inline()).toEqual([reference('1', 'Ann')])
    expect(onResolved).not.toHaveBeenCalled()
    const gone = await setUp()
    gone.type('@ann')
    await tick()
    gone.press('Enter')
    gone.editor.destroy()
    await tick()
    expect(gone.onResolved).not.toHaveBeenCalled()
  })
})

describe('ReferencePicker: closings', () => {
  it('takes the only match, any case, as an undo step of its own', async () => {
    const { editor, type, inline, asking } = await setUp()
    type('x [[aNN ')
    await tick()
    type(']]')
    await tick()
    expect(inline()).toEqual([{ type: 'text', text: 'x ' }, reference('1', 'Full 1')])
    type(' y')
    editor.commands.undo()
    expect(inline()).toHaveLength(2)
    editor.commands.undo()
    expect(editor.getText()).toBe('x [[aNN ]]')
    await tick()
    expect(editor.getText()).toBe('x [[aNN ]]')
    expect(asking()).toBeNull()
  })

  it('waits for the answer, then replaces the text without moving a cursor that went on', async () => {
    const { editor, type, inline } = await setUp({ search: { debounce: 1000 } })
    type('[[ann]] and on')
    expect(editor.getText()).toBe('[[ann]] and on')
    await tick()
    expect(inline()).toEqual([reference('1', 'Full 1'), { type: 'text', text: ' and on' }])
    type('!')
    expect(editor.getText()).toBe('Full 1 and on!')
  })

  it('replaces text that moved, and leaves text that changed', async () => {
    const moved = await setUp()
    moved.type('[[ann]]')
    moved.editor.view.dispatch(moved.editor.state.tr.insertText('hey ', 1))
    await tick()
    expect(moved.editor.getText()).toBe('hey Full 1')
    moved.editor.destroy()
    const changed = await setUp()
    changed.type('[[ann]] x')
    changed.editor.view.dispatch(changed.editor.state.tr.insertText('i', 3, 4))
    await tick()
    expect(changed.editor.getText()).toBe('[[inn]] x')
  })

  it('takes two closed one after the other', async () => {
    const { type, editor } = await setUp()
    type('[[ann]] [[ann smith]]')
    await tick()
    expect(editor.getText()).toBe('Full 1 Full 4')
  })

  it('settles each closed mention by itself', async () => {
    const { type, editor, asking, press } = await setUp()
    type('[[zz]] [[ann]] @a')
    await tick()
    expect(editor.getText()).toBe('[[zz]] Full 1 @a')
    expect(asking()?.query).toBe('a')
    type(' [[zz]] @b')
    press('Escape')
    await tick()
    expect(asking()).toBeNull()
  })

  it('leaves a mention it left as text alone when a later search finds one match', async () => {
    const one = { groups: [{ kind: 'person', label: '', shows: [], results: [PEOPLE[1]], next: null }] }
    const { type, editor, fetching } = await setUp()
    type('[[bob]]')
    await tick()
    fetching.mockResolvedValue(one)
    type(' @bob')
    await tick()
    type(' [[bob]]')
    await tick()
    expect(editor.getText()).toBe('[[bob]] @bob Full 2')
  })

  it("matches letters, not what they're written as in capitals", async () => {
    const results = [{ id: '1', text: 'Strasse' }]
    const search = async () => ({ groups: [{ kind: 'person', label: '', shows: [], results, next: null }] })
    const { type, editor } = await setUp({ search: { search } })
    type('[[straße]]')
    await tick()
    expect(editor.getText()).toBe('[[straße]]')
  })

  it("puts it in with its own kind's first show", async () => {
    const page = { ...kind('page', ['[[', ']]']), shows: [{ key: 'title', label: 'Title' }] }
    const search = async () => ({ groups: [{ ...page, results: [PEOPLE[0]], next: null }] })
    const { type, inline } = await setUp({ kinds: [kind('person', ['[[', ']]']), page], search: { search } })
    type('[[ann]]')
    await tick()
    expect(inline()).toMatchObject([{ attrs: { kind: 'page', show: 'title' } }])
  })

  it('stays text without a match, asking again only once shortened', async () => {
    const { editor, type, erase, asking } = await setUp()
    type('[[an]]')
    expect(asking()?.query).toBe('an')
    await tick()
    expect(asking()).toBeNull()
    expect(editor.getText()).toBe('[[an]]')
    erase()
    expect(asking()).toBeNull()
    erase(2)
    expect(asking()?.query).toBe('a')
  })

  it('stays open with several matches, to choose from', async () => {
    const { type, press, asking, inline } = await setUp()
    type('[[bob]]')
    await tick()
    expect(asking()?.query).toBe('bob')
    expect(inline()).toEqual([{ type: 'text', text: '[[bob]]' }])
    press('ArrowDown')
    press('Enter')
    expect(inline()).toEqual([reference('3', 'Bob')])
  })

  it('takes the one moved to with the arrows, if it matches', async () => {
    const { type, press, inline } = await setUp()
    type('[[bob')
    await tick()
    press('ArrowDown')
    type(']]')
    await tick()
    expect(inline()).toEqual([reference('3', 'Full 3')])
    editor?.destroy()
    const other = await setUp()
    other.type('[[ann')
    await tick()
    other.press('ArrowDown')
    other.type(']]')
    await tick()
    expect(other.inline()).toEqual([reference('1', 'Full 1')])
  })

  it("doesn't count one the picker only made active", async () => {
    const { type, inline, search } = await setUp()
    type('[[bob')
    await tick()
    expect(search.getState().active?.id).toBe('2')
    type(']]')
    await tick()
    expect(inline()).toEqual([{ type: 'text', text: '[[bob]]' }])
  })

  it('counts only the kinds with that closing', async () => {
    const both = [kind('person', ['[[', ']]']), kind('page', ['[['])]
    const results = [{ id: '1', text: 'Ann' }]
    const search = async () => ({
      groups: both.map((each) => ({ ...each, results, next: null })),
    })
    const { type, inline } = await setUp({ kinds: both, search: { search } })
    type('[[ann]]')
    await tick()
    expect(inline()).toEqual([reference('1', 'Full 1')])
  })

  it('stays open and as typed when the search failed', async () => {
    const search = () => Promise.reject(new Error('down'))
    const { type, editor, asking, search: state } = await setUp({ search: { search } })
    type('[[ann]]')
    await tick()
    expect(editor.getText()).toBe('[[ann]]')
    expect(asking()?.query).toBe('ann')
    expect(state.getState().groups[0].status).toBe('failed')
  })

  it('leaves the text when its kind is gone, and does nothing in an editor that is', async () => {
    let answer: (value: { groups: ReferenceGroup[] }) => void = () => {}
    const groups = [{ kind: 'person', label: '', shows: [], results: [PEOPLE[0]], next: null }]
    const search = () => new Promise<{ groups: ReferenceGroup[] }>((resolve) => (answer = resolve))
    const kinds = vi.fn(async () => [kind('person', ['[[', ']]'])])
    const first = await setUp({ search: { search, kinds } })
    first.type('[[ann]] x')
    kinds.mockResolvedValue([])
    await first.search.load()
    answer({ groups })
    await tick()
    expect(first.editor.getText()).toBe('[[ann]] x')
    kinds.mockResolvedValue([kind('person', ['[[', ']]'])])
    const second = await setUp({ search: { search, kinds } })
    second.type('[[ann]]')
    const dispatch = vi.spyOn(second.editor.view, 'dispatch')
    second.editor.destroy()
    answer({ groups })
    await tick()
    expect(dispatch).not.toHaveBeenCalled()
  })

  it("doesn't take a closing pasted along with its opening", async () => {
    const { editor, askings } = await setUp()
    editor.view.dispatch(editor.state.tr.insertText('[[ann]]'))
    await tick()
    expect(editor.getText()).toBe('[[ann]]')
    expect(askings).toEqual([])
  })
})

describe('ReferencePicker: its place in the editor', () => {
  it('ends the asking and stops listening when the editor goes', async () => {
    const { editor, type, askings, search } = await setUp()
    type('@a')
    editor.destroy()
    expect(askings[askings.length - 1]).toBeNull()
    expect(search.getState().open).toBe(false)
    const { length } = askings
    await search.load()
    expect(askings).toHaveLength(length)
    const quiet = await setUp()
    quiet.editor.destroy()
    expect(quiet.askings).toEqual([])
  })

  it('goes on when a plugin is added while it asks', async () => {
    const { editor, type, asking, search } = await setUp()
    type('@a')
    const { Plugin } = await import('@tiptap/pm/state')
    editor.registerPlugin(new Plugin({}))
    expect(asking()?.query).toBe('a')
    expect(search.getState()).toMatchObject({ open: true, query: 'a' })
  })

  it('loads the kinds unless they are loaded or loading, and again after a failure', async () => {
    const kinds = vi.fn(async () => [kind('person', ['@'])])
    const search = createReferenceSearch({ kinds, search: vi.fn(), target: vi.fn() })
    const make = () => {
      editor?.destroy()
      editor = new Editor({ extensions: [StarterKit, Reference, ReferencePicker.configure({ search })] })
      return tick()
    }
    await make()
    await make()
    expect(kinds).toHaveBeenCalledTimes(1)
    kinds.mockRejectedValueOnce(new Error('down'))
    await search.load()
    await make()
    expect(kinds).toHaveBeenCalledTimes(3)
    expect(search.getState().kindsStatus).toBe('ready')
  })

  it('has a name of its own', () => {
    expect(ReferencePicker.name).toBe('referencePicker')
  })

  it('works with nobody listening', async () => {
    const search = createReferenceSearch({
      kinds: async () => [kind('person', ['@'])],
      search: async () => ({ groups: [{ kind: 'person', label: '', shows: [], results: PEOPLE, next: null }] }),
      target: async () => ({ shows: [{ key: 'name', label: '', text: 'Full', href: null }] }),
    })
    editor = new Editor({ extensions: [StarterKit, Reference, ReferencePicker.configure({ search })] })
    await tick()
    editor.commands.insertContent('@')
    await tick()
    const event = new KeyboardEvent('keydown', { key: 'Enter' })
    editor.view.someProp('handleKeyDown', (handle) => handle(editor!.view, event))
    await tick()
    expect(editor.getText()).toBe('Full')
  })

  it('does nothing without a search, and says when the node is missing', () => {
    editor = new Editor({ extensions: [StarterKit, ReferencePicker], content: '<p>@</p>' })
    expect(editor.getText()).toBe('@')
    const search = createReferenceSearch({ kinds: async () => [], search: vi.fn(), target: vi.fn() })
    expect(() => new Editor({ extensions: [StarterKit, ReferencePicker.configure({ search })] })).toThrow(
      'ReferencePicker needs the Reference node among the extensions'
    )
  })
})
