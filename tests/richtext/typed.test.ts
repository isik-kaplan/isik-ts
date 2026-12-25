// @vitest-environment jsdom
import { Editor } from '@tiptap/core'
import { closeHistory } from '@tiptap/pm/history'
import { AllSelection, Plugin } from '@tiptap/pm/state'
import StarterKit from '@tiptap/starter-kit'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { ReferencePicker } from '../../src/richtext/picker'
import {
  type ReferenceKind,
  type ReferenceSearchOptions,
  type ReferenceTypedMatch,
  createReferenceSearch,
} from '../../src/richtext/references'
import { Reference } from '../../src/richtext/tiptap'
import { matchTyped } from '../../src/richtext/typed'

const kind = (name: string, ...patterns: string[]): ReferenceKind => ({
  ...{ kind: name, label: name, mentions: [{ opens: '@', closes: null }] },
  ...{ shows: [{ key: 'name', label: 'Name' }], filters: [], typed: patterns.map((pattern) => ({ pattern })) },
})
const order = kind('order', 'ORD-([0-9]+)')

describe('matchTyped', () => {
  const texts = (text: string, ...kinds: ReferenceKind[]) =>
    matchTyped(text, kinds.length > 0 ? kinds : [order]).map((each) => each.text)

  it('finds each text and its place', () => {
    expect(matchTyped('ORD-1, (ORD-22) ORD-3', [order])).toEqual([
      { from: 0, to: 5, text: 'ORD-1' },
      { from: 8, to: 14, text: 'ORD-22' },
      { from: 16, to: 21, text: 'ORD-3' },
    ])
    expect(texts('ord-1 ORD- nothing')).toEqual([])
    expect(texts('')).toEqual([])
  })

  it('takes none that is part of a longer word, number or address', () => {
    const joined = ['XORD-1', '5ORD-1', 'e\u0301ORD-1', 'x-ORD-1', '_ORD-1', '@ORD-1', '1.ORD-1', '1,ORD-1']
    const goesOn = ['ORD-1b', 'ORD-1é', 'ORD-1\u0301', 'ORD-1\u0661', 'ORD-1_', 'ORD-1-5', 'ORD-1@shop.com']
    const addresses = ['https://a.com/ORD-1', 'www.a.com/ORD-1', 'WWW.a/ORD-1', 'shop.com/x/ORD-1', 'a://ORD-1']
    for (const text of [...joined, ...goesOn, 'ORD-1.5', 'ORD-1,5', ...addresses]) expect(texts(text), text).toEqual([])
  })

  it('takes one beside a sign, a gap, or a letter of a script without spaces', () => {
    const beside = ['ORD-1.', 'ORD-1, 5', "ORD-1's", 'x.ORD-1', '#ORD-1', '\ufffcORD-1\ufffc', '注文ORD-1を', 'กORD-1ก']
    for (const text of [...beside, 'a/ORD-1', 'https://a.com ORD-1', 'ORD-1 https://a.com/x', '😀ORD-1', 'a. ORD-1']) {
      expect(texts(text), text).toEqual(['ORD-1'])
    }
  })

  it('takes the longest at a place, whichever kind declares it', () => {
    const long = kind('long', 'ORD-[0-9]+/[0-9]+')
    expect(texts('ORD-1/2 ORD-3', order, long)).toEqual(['ORD-1/2', 'ORD-3'])
    expect(texts('ORD-1/2', long, order)).toEqual(['ORD-1/2'])
  })

  it('reads alternatives whole, and passes over a pattern it cannot read, an empty one, or none', () => {
    expect(texts('AB-1 CD-2x', kind('either', 'AB-1|CD-2'))).toEqual(['AB-1'])
    expect(texts('ORD-1', kind('bad', '(', '', 'a*'), order)).toEqual(['ORD-1'])
    expect(texts('ORD-1', { ...order, typed: undefined })).toEqual([])
    expect(texts('a\ufffcb', kind('any', 'a[^x]b'))).toEqual([])
  })
})

Object.assign(Range.prototype, { getClientRects: () => [], getBoundingClientRect: () => new DOMRect() })

let editor: Editor | undefined
afterEach(() => {
  editor?.destroy()
  editor = undefined
  vi.useRealTimers()
})

const tick = () => new Promise((resolve) => setTimeout(resolve, 0))
const match = (text: string): ReferenceTypedMatch => ({
  ...{
    text,
    kind: 'order',
    id: text.slice(4),
    show: 'name',
    shown: { text: `Order ${text.slice(4)}`, href: `/${text}` },
  },
})

/** An editor whose typed texts wait for `answer`, which finds every one of them but ORD-404. */
async function setUp(content = '<p></p>', options: Partial<ReferenceSearchOptions> = {}) {
  const waiting: Array<(result: { matches: ReferenceTypedMatch[] }) => void> = []
  const typed = vi.fn(
    (_texts: string[], _signal: AbortSignal) =>
      new Promise<{ matches: ReferenceTypedMatch[] }>((resolve) => waiting.push(resolve))
  )
  const search = createReferenceSearch({
    kinds: async () => [order],
    search: async () => ({ groups: [] }),
    target: async () => ({ shows: [] }),
    typed,
    ...options,
  })
  const onResolved = vi.fn()
  const made = new Editor({
    element: document.body.appendChild(document.createElement('div')),
    extensions: [
      StarterKit.configure({ trailingNode: false }),
      Reference,
      ReferencePicker.configure({ search, onResolved }),
    ],
    content,
  })
  editor = made
  await tick()
  made.commands.focus('end')
  const type = (text: string) => {
    for (const sign of text) made.view.dispatch(made.state.tr.insertText(sign))
  }
  const paste = (text: string, meta: object = { uiEvent: 'paste' }) => {
    const tr = made.state.tr
    const nodes = text.split('\n').map((line) => made.schema.nodes.paragraph.create(null, made.schema.text(line)))
    if (nodes.length === 1) tr.insertText(text)
    else tr.replaceWith(0, tr.doc.content.size, nodes)
    Object.entries(meta).forEach(([key, value]) => tr.setMeta(key, value))
    made.view.dispatch(closeHistory(tr))
  }
  const answer = async (at = waiting.length - 1) => {
    const texts = typed.mock.calls[at][0]
    waiting[at]({ matches: texts.filter((text) => text !== 'ORD-404').map(match) })
    await tick()
  }
  const text = () => made.getText({ blockSeparator: '|' })
  const asked = () => typed.mock.calls.map(([texts]) => texts)
  return { editor: made, search, typed, onResolved, type, paste, answer, text, asked }
}

describe('ReferencePicker: typed texts', () => {
  it('asks once a sign follows, and puts the answer in without moving the cursor', async () => {
    const { editor, type, answer, text, asked, onResolved } = await setUp()
    type('see ORD-1')
    expect(asked()).toEqual([])
    type(' ')
    expect(asked()).toEqual([['ORD-1']])
    type('now')
    expect(text()).toBe('see ORD-1 now')
    await answer()
    expect(text()).toBe('see Order 1 now')
    expect(editor.getJSON().content?.[0].content?.[1]).toEqual({
      ...{ type: 'reference', attrs: { kind: 'order', id: '1', show: 'name', text: 'Order 1' } },
    })
    expect(editor.state.selection.from).toBe(editor.state.doc.content.size - 1)
    expect(onResolved.mock.calls).toEqual([
      [{ kind: 'order', id: '1', show: 'name', text: 'Order 1', href: '/ORD-1', hidden: false }],
    ])
    type('!')
    expect(asked()).toHaveLength(1)
  })

  it('asks on Enter, a line break, and a sign', async () => {
    const { editor, type, asked, answer, text } = await setUp()
    type('ORD-1')
    editor.commands.splitBlock()
    type('ORD-2')
    editor.commands.setHardBreak()
    type('ORD-3.')
    expect(asked()).toEqual([['ORD-1'], ['ORD-2'], ['ORD-3']])
    for (const at of [2, 0, 1]) await answer(at)
    expect(text()).toBe('Order 1|Order 2\nOrder 3.')
  })

  it('asks for a text and its sign put in at once, and for one a space cuts out', async () => {
    const { editor, type, asked } = await setUp()
    editor.view.dispatch(editor.state.tr.insertText('ORD-1 '))
    type('ORD-25')
    editor.commands.setTextSelection(12)
    type(' ')
    expect(asked()).toEqual([['ORD-1'], ['ORD-2']])
  })

  it('asks for nothing it did not see finished', async () => {
    const { editor, type, asked } = await setUp('<p>ORD-7 x</p><p>ORD-8 y</p>')
    type(' z')
    editor.commands.setTextSelection(8)
    editor.commands.deleteRange({ from: 7, to: 8 })
    editor.commands.setTextSelection(6)
    type('0')
    // Text put in elsewhere, or by another writer.
    editor.view.dispatch(editor.state.tr.insertText('ORD-9 ', 1))
    editor.commands.setTextSelection(editor.state.doc.content.size - 1)
    editor.view.dispatch(editor.state.tr.insertText(' ORD-9 ').setMeta('addToHistory', false))
    editor.commands.setContent('<p>ORD-5 </p><p>ORD-6 !</p>')
    editor.view.dispatch(editor.state.tr.setSelection(new AllSelection(editor.state.doc)))
    expect(asked()).toEqual([])
  })

  it('leaves code, links and an open mention alone', async () => {
    const { editor, type, asked, search } = await setUp('<pre><code>x</code></pre>')
    type(' ORD-1 ')
    editor.commands.setContent('<p>a <code>ORD-2</code></p>')
    editor.commands.focus('end')
    editor.commands.unsetCode()
    type(' ')
    editor.commands.setContent('<p>a <a href="https://a.com">ORD-3</a></p>')
    editor.commands.focus('end')
    editor.view.dispatch(editor.state.tr.setStoredMarks([]).insertText(' '))
    editor.commands.setContent('<p></p>')
    type('@x ORD-4 ')
    expect(search.getState().open).toBe(true)
    expect(asked()).toEqual([])
  })

  it('leaves a text that is the open mention itself', async () => {
    const { type, asked } = await setUp('<p></p>', { kinds: async () => [kind('order', '@[0-9]+')] })
    type('@10 ')
    expect(asked()).toEqual([])
  })

  it('asks for what stands before an open mention', async () => {
    const { type, asked, paste, search } = await setUp()
    type('ORD-1@')
    expect(asked()).toEqual([])
    type(' ORD-2 @')
    expect(asked()).toEqual([['ORD-2']])
    paste(' ORD-3 @x')
    expect(search.getState().open).toBe(true)
    expect(asked()).toEqual([['ORD-2'], ['ORD-3']])
  })

  it('keeps the text when nothing is found or the request fails', async () => {
    const { type, answer, text, onResolved, editor } = await setUp()
    type('ORD-404 ')
    const before = editor.state.doc
    await answer()
    expect(editor.state.doc).toBe(before)
    expect(text()).toBe('ORD-404 ')
    expect(onResolved).not.toHaveBeenCalled()
    const failing = await setUp('<p></p>', { typed: async () => Promise.reject(new Error('down')) })
    failing.type('ORD-1 ')
    await tick()
    expect(failing.text()).toBe('ORD-1 ')
  })

  it('replaces only a text still there as it was', async () => {
    const { editor, type, answer, text } = await setUp()
    type('ORD-1 ')
    editor.view.dispatch(editor.state.tr.insertText('9', 6))
    await answer()
    expect(text()).toBe('ORD-19 ')
    type('ORD-2.')
    type('5')
    await answer()
    expect(text()).toBe('ORD-19 ORD-2.5')
    type(' ORD-3 ')
    const { size } = editor.state.doc.content
    editor.view.dispatch(
      editor.state.tr.addMark(size - 7, size - 2, editor.schema.marks.link.create({ href: 'https://a.com' }))
    )
    await answer()
    expect(text()).toBe('ORD-19 ORD-2.5 ORD-3 ')
  })

  it('leaves a text the cursor or an end of the selection is inside of, or of a locked editor', async () => {
    const { editor, type, answer, text } = await setUp('<p>ab</p>')
    const selections = [3, { from: 1, to: 4 }, { from: 4, to: 9 }]
    for (const selection of selections) {
      editor.commands.setContent('<p></p>')
      type('ORD-1 xyz')
      editor.commands.setTextSelection(selection)
      await answer()
      expect(text(), JSON.stringify(selection)).toBe('ORD-1 xyz')
    }
    editor.commands.setContent('<p></p>')
    type('ORD-1 ')
    editor.setEditable(false)
    await answer()
    expect(text()).toBe('ORD-1 ')
  })

  it('replaces a text the selection ends beside or holds whole', async () => {
    const { editor, type, answer, text } = await setUp()
    for (const selection of [1, 6, { from: 1, to: 7 }]) {
      editor.commands.setContent('<p></p>')
      type('ORD-1 ')
      editor.commands.setTextSelection(selection)
      await answer()
      expect(text(), JSON.stringify(selection)).toBe('Order 1 ')
    }
  })

  it('gives the text back with one undo, and leaves it until it is edited', async () => {
    const { editor, type, answer, text, erase, asked } = await setUp().then((all) => ({
      ...all,
      erase: () =>
        all.editor.commands.deleteRange({
          from: all.editor.state.selection.from - 1,
          to: all.editor.state.selection.from,
        }),
    }))
    type('ORD-1 ')
    await answer()
    type('x')
    editor.commands.undo()
    expect(text()).toBe('Order 1 ')
    editor.commands.undo()
    expect(text()).toBe('ORD-1 ')
    erase()
    type(' ')
    expect(asked()).toHaveLength(1)
    erase()
    type('2 ')
    expect(asked()).toEqual([['ORD-1'], ['ORD-12']])
    // Edited and made the same again, it's asked for again.
    for (let at = 0; at < 3; at++) erase()
    type('1 ')
    expect(asked()).toHaveLength(3)
  })

  it('asks for the same text elsewhere while one given back is left alone', async () => {
    const { editor, type, answer, asked, text } = await setUp()
    type('ORD-1 ')
    await answer()
    editor.commands.undo()
    type('ORD-1 ')
    expect(asked()).toHaveLength(2)
    await answer()
    expect(text()).toBe('ORD-1 Order 1 ')
  })

  it('is a step apart from what is typed beside it after, and no step when nothing is found', async () => {
    const { editor, type, answer, text } = await setUp()
    type('ORD-1 ')
    editor.commands.setTextSelection(6)
    await answer()
    type('y')
    expect(text()).toBe('Order 1y ')
    editor.commands.undo()
    expect(text()).toBe('Order 1 ')
    editor.commands.setContent('<p></p>')
    editor.view.dispatch(closeHistory(editor.state.tr))
    type('ORD-404 ')
    await answer()
    type('x')
    editor.commands.undo()
    expect(text()).toBe('')
  })

  it('keeps the marks around it', async () => {
    const { editor, type, answer } = await setUp()
    editor.commands.setBold()
    type('ORD-1 ')
    await answer()
    expect(editor.getJSON().content?.[0].content?.[0].marks).toEqual([{ type: 'bold' }])
  })

  it('asks for all the texts of a paste at once, each once, and puts them in as one step', async () => {
    const { editor, paste, answer, text, asked, onResolved } = await setUp()
    paste('ORD-1 and ORD-2\nORD-1, ORD-404, XORD-3')
    expect(asked()).toEqual([['ORD-1', 'ORD-2', 'ORD-404']])
    await answer()
    expect(text()).toBe('Order 1 and Order 2|Order 1, ORD-404, XORD-3')
    expect(onResolved).toHaveBeenCalledTimes(2)
    editor.commands.undo()
    expect(text()).toBe('ORD-1 and ORD-2|ORD-1, ORD-404, XORD-3')
    editor.commands.undo()
    expect(text()).toBe('')
    await tick()
    expect(asked()).toHaveLength(1)
  })

  it('asks for a text a paste completes, not for those around it, and not on a drop', async () => {
    const { editor, paste, asked } = await setUp('<p>ORD-5 ORD- ORD-6</p>')
    editor.commands.setTextSelection(11)
    paste('1')
    expect(asked()).toEqual([['ORD-1']])
    editor.commands.setTextSelection(6)
    paste(' x')
    editor.commands.setTextSelection(1)
    paste('see ')
    expect(asked()).toHaveLength(1)
    editor.commands.focus('end')
    paste(' ORD-2', { uiEvent: 'drop' })
    expect(asked()).toHaveLength(1)
  })

  it('answers each request by itself', async () => {
    const { type, answer, text } = await setUp()
    type('ORD-1 ORD-404 ORD-1 ')
    await answer(1)
    expect(text()).toBe('ORD-1 ORD-404 ORD-1 ')
    await answer(2)
    expect(text()).toBe('ORD-1 ORD-404 Order 1 ')
    await answer(0)
    expect(text()).toBe('Order 1 ORD-404 Order 1 ')
  })

  it('waits for a composition to end', async () => {
    const { editor, type, answer, text } = await setUp()
    type('ORD-1 ')
    let composing = true
    Object.defineProperty(editor.view, 'composing', { get: () => composing })
    await answer()
    expect(text()).toBe('ORD-1 ')
    composing = false
    editor.view.dom.dispatchEvent(new CompositionEvent('compositionend'))
    await tick()
    expect(text()).toBe('ORD-1 ')
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(text()).toBe('Order 1 ')
  })

  it('goes on when a plugin joins the editor, and stops with it', async () => {
    const { editor, type, answer, text, typed } = await setUp()
    type('ORD-1 ')
    editor.registerPlugin(new Plugin({}))
    await tick()
    expect(typed.mock.calls[0][1].aborted).toBe(false)
    expect(typed).toHaveBeenCalledTimes(1)
    await answer()
    expect(text()).toBe('Order 1 ')
    type('ORD-2 ')
    const { view } = editor
    const dispatch = vi.spyOn(view, 'dispatch')
    editor.destroy()
    await tick()
    expect(typed.mock.calls[1][1].aborted).toBe(true)
    await answer()
    expect(dispatch).not.toHaveBeenCalled()
  })

  it('does nothing when the search cannot say what a text is', async () => {
    const { type, text, search } = await setUp('<p></p>', { typed: undefined })
    type('ORD-1 ')
    expect(search.findTyped).toBeNull()
    expect(text()).toBe('ORD-1 ')
  })
})
