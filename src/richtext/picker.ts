// Typing a reference in a Tiptap editor: what counts as asking for one, the keys while the picker is open,
// and putting the node in. The search is `createReferenceSearch`; drawing the picker is the app's.
import { Extension } from '@tiptap/core'
import { closeHistory } from '@tiptap/pm/history'
import { Plugin, PluginKey, type Transaction } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'

import type { ReferenceAttrs, ReferenceChoice, ReferenceKind, ReferenceSearch, ResolvedReference } from './references'
import { findReferences } from './tiptap'
import { GAP, blockText, changedAtCursor, endsInWord, standing, typedPlugin } from './typed'

// The variables' own opening. A picker for those answers it, so nothing after it is a reference.
const VARIABLE = '{{'

const mayOpen = (opens: string, before: string) => [...opens].length > 1 || !endsInWord(before)

/** A mention being typed, in the text before the cursor. */
export interface MentionMatch {
  /** Where the opening starts, in that text. */
  from: number
  opens: string
  query: string
  /** The kinds it asks for. */
  kinds: string[]
  /** The kinds whose closing was just typed. None while it's still being typed. */
  closed: string[]
}

/**
 * The mention being typed at the end of `text`: the last opening that isn't followed by a space, the
 * longest where several start alike. Null when there's none, or when it closed earlier in the text.
 */
export function matchMention(text: string, kinds: readonly ReferenceKind[]): MentionMatch | null {
  const openings = [VARIABLE, ...kinds.flatMap(({ mentions }) => mentions.map(({ opens }) => opens))].sort(
    (a, b) => b.length - a.length
  )
  let last: { from: number; opens: string } | null = null
  for (let at = 0; text[at];) {
    const opens = openings.find((each) => text.startsWith(each, at) && mayOpen(each, text.slice(0, at)))
    if (opens !== undefined && !/^\s/.test(text.slice(at + opens.length))) last = { from: at, opens }
    at += opens?.length ?? 1
  }
  if (last === null) return null
  const { from, opens } = last
  const typed = text.slice(from + opens.length)
  if (typed.includes(GAP)) return null

  const asked: string[] = []
  const closed: string[] = []
  let query = typed
  for (const { kind, mentions } of kinds) {
    for (const mention of mentions) {
      if (mention.opens !== opens || asked.includes(kind)) continue
      const { closes } = mention
      if (closes !== null) {
        const end = typed.indexOf(closes)
        const shut = typed.includes(closes)
        if (end === 0 || (shut && end + closes.length < typed.length)) continue
        if (shut) closed.push(kind)
        // Nor is part of the closing part of the query: "[[Ann]" still asks for Ann.
        const parts = [closes, ...[...closes].map((_, length) => closes.slice(0, length)).reverse()]
        query = typed.slice(0, typed.length - parts.find((each) => typed.endsWith(each))!.length)
      }
      asked.push(kind)
    }
  }
  return asked.length > 0 ? { from, opens, query, kinds: asked, closed } : null
}

/** What the writer is asking for, for the app to draw its picker by. */
export interface ReferenceAsking {
  query: string
  /** Where the mention starts on the screen, read when called. */
  clientRect: () => { left: number; right: number; top: number; bottom: number }
  /** Puts an option in, as a click on it does; without one, the active option. False when there's none. */
  insert: (target?: { kind: string; id: string; show?: string }) => boolean
  /** Closes the picker and leaves the text as typed, as Escape does. */
  dismiss: () => void
}

export interface ReferencePickerOptions {
  /** From `createReferenceSearch`, one for each editor. */
  search: ReferenceSearch | null
  /** Hears the asking start, change and end. The options themselves are in the search's state. */
  onAsking: (asking: ReferenceAsking | null) => void
  /** Hears what a reference just put in shows and where it leads, to add to the document's `references`. */
  onResolved: (reference: ResolvedReference) => void
  /** Hears a filter chosen with the keys that takes typing, for the app to focus its input. */
  onFilterInput: (filter: { kind: string; name: string }) => void
}

/** The mention at the cursor, or one just closed, by its place in the document. */
interface Mention {
  from: number
  to: number
  text: string
  query: string
  kinds: string[]
}

/** A mention whose closing was typed, until the search answers. */
interface ClosedMention extends Mention {
  key: number
  movedTo: { kind: string; id: string } | null
}

interface PickerState {
  asking: Mention | null
  closed: ClosedMention[]
  /** The mention not to ask for again while its query starts with `query`. */
  stopped: { from: number; query: string } | null
  /** The last change was made at the cursor, and not by undo. */
  typed: boolean
  keys: number
}

interface PickerMeta {
  /** The mention to stop asking for. */
  stop?: PickerState['stopped']
}

// Stryker disable next-line ArrayDeclaration: an entry without a mention's text is dropped at the first change.
const EMPTY: PickerState = { asking: null, closed: [], stopped: null, typed: false, keys: 0 }

const pickerKey = new PluginKey<PickerState>()

function mentionAt(tr: Transaction, kinds: readonly ReferenceKind[]) {
  const { $from, empty } = tr.selection
  const { reference } = tr.doc.type.schema.nodes
  if (!empty || !$from.parent.canReplaceWith($from.index(), $from.index(), reference)) return null
  const text = blockText($from.parent).slice(0, $from.parentOffset)
  const match = matchMention(text, kinds)
  return match && { ...match, from: $from.start() + match.from, to: $from.pos, text: text.slice(match.from) }
}

const normal = (text: string) => text.trim().normalize().toLowerCase()

/** The next state: what's asked for now, and what of the earlier mentions still stands. */
function advance(tr: Transaction, before: PickerState, search: ReferenceSearch, editable: boolean): PickerState {
  const { mapping } = tr
  const { stop }: PickerMeta = tr.getMeta(pickerKey) ?? {}
  const { kinds, active, moved } = search.getState()
  const typed = tr.docChanged ? changedAtCursor(tr) : before.typed && !tr.selectionSet
  const was = before.asking && { ...before.asking, from: mapping.map(before.asking.from) }
  const old = before.stopped && { ...before.stopped, from: mapping.map(before.stopped.from) }
  const closed = standing(before.closed, tr)
  const next = { ...before, asking: null, closed, stopped: null, typed }

  const match = editable ? mentionAt(tr, kinds) : null
  if (!match) return next
  const { from, to, text, query } = match
  const ended = stop ?? old
  const stopped = ended?.from === from ? ended : null
  if (stopped && query.startsWith(stopped.query)) return { ...next, stopped }
  const goesOn = was?.from === from
  // A cursor put into old text asks for nothing; nor does typing on after a sentence with a sign in it.
  if (!goesOn && (match.closed.length > 0 || (!stopped && (!typed || /\s/.test(query))))) return next
  const same = goesOn && was.to === to && was.text === text
  if (same) return { ...next, asking: before.asking }
  const asking = { from, to, text, query, kinds: match.kinds }
  if (match.closed.length === 0) return { ...next, asking }
  const waits = { ...asking, kinds: match.closed, key: before.keys, movedTo: moved ? active : null }
  return { ...next, asking, closed: [...closed, waits], keys: before.keys + 1 }
}

/** The option a closing takes: the one moved to if it matches, else the only match. Null with several. */
function closingChoice(options: ReferenceChoice[], { query, kinds, movedTo }: ClosedMention) {
  const matches = options.filter(({ kind, text }) => kinds.includes(kind) && normal(text) === normal(query))
  const moved = matches.find(({ kind, id }) => kind === movedTo?.kind && id === movedTo.id)
  return moved ?? (matches.length > 1 ? null : matches[0])
}

/** Puts the reference in place of what was typed, as an undo step of its own, then its text as shown. */
async function insert(view: EditorView, at: Mention, attrs: ReferenceAttrs, options: Listening) {
  const { search, onResolved } = options
  // Asked before the picker closes, which forgets what the open shows had.
  const shown = search.resolve(attrs)
  const { doc, schema, tr } = view.state
  const node = schema.nodes.reference.create(attrs, null, doc.resolve(at.from + 1).marks())
  view.dispatch(closeHistory(tr.replaceWith(at.from, at.to, node)))
  view.dispatch(closeHistory(view.state.tr))

  const answer = await shown
  if (!answer || view.isDestroyed) return
  const { text, href } = answer
  const fill = view.state.tr.setMeta('addToHistory', false)
  for (const { node, pos } of findReferences(fill.doc, attrs)) {
    if (node.attrs.text === attrs.text) fill.setNodeMarkup(pos, undefined, { ...node.attrs, text }, node.marks)
  }
  view.dispatch(fill)
  const { kind, id, show } = attrs
  onResolved({ kind, id, show, text, href, hidden: false })
}

type Listening = ReferencePickerOptions & { search: ReferenceSearch }

const stateOf = (view: EditorView) => pickerKey.getState(view.state) as PickerState

/** Stops asking while the query starts with `query`; with `from`, only for the mention there. */
function stopAsking(view: EditorView, query: string, from?: number) {
  const { asking } = stateOf(view)
  if (asking) view.dispatch(view.state.tr.setMeta(pickerKey, { stop: { from: from ?? asking.from, query } }))
}

function insertChosen(view: EditorView, options: Listening, target?: { kind: string; id: string; show?: string }) {
  const { asking } = stateOf(view)
  const attrs = asking && options.search.choose(target)
  if (!attrs) return false
  insert(view, asking, attrs, options)
  return true
}

function isRightToLeft(view: EditorView): boolean {
  const { node } = view.domAtPos(view.state.selection.from)
  const element = node.nodeType === 1 ? (node as Element) : node.parentElement!
  return getComputedStyle(element).direction === 'rtl'
}

function handleKey(view: EditorView, event: KeyboardEvent, options: Listening): boolean {
  const { search } = options
  if (!stateOf(view).asking || event.isComposing || view.composing) return false
  if (event.shiftKey || event.ctrlKey || event.metaKey) return false
  if (event.altKey) {
    if (event.key === 'ArrowDown') return search.openFilters()
    return event.key === 'ArrowUp' && search.closeFilters()
  }
  const inFilters = search.getState().filters !== null
  switch (event.key) {
    case 'ArrowDown':
      return search.move(1)
    case 'ArrowUp':
      return search.move(-1)
    case 'ArrowLeft':
    case 'ArrowRight':
      if (inFilters) return search.moveFilter(isRightToLeft(view) === (event.key === 'ArrowLeft') ? 1 : -1)
      return isRightToLeft(view) === (event.key === 'ArrowLeft') ? search.openShows() : search.closeShows()
    case 'Enter':
    case 'Tab':
      if (inFilters) {
        const { kind, name, value } = search.toggleFilter()!
        if (value === null) options.onFilterInput({ kind, name })
        return true
      }
      // With options drawn the key is the picker's, even while they are for an earlier query.
      return insertChosen(view, options) || search.getState().active !== null
    case 'Escape':
      // Nor is it for a dialog around the editor.
      event.stopPropagation()
      if (!search.closeFilters()) stopAsking(view, '')
      return true
  }
  return false
}

function pickerView(view: EditorView, options: Listening) {
  const { search, onAsking } = options
  // What an earlier view of this editor began to settle, it settles.
  let last: PickerState = { ...EMPTY, keys: stateOf(view).keys }

  const settle = async ({ key }: ClosedMention) => {
    const found = await search.answer()
    if (view.isDestroyed) return
    const at = stateOf(view).closed.find((each) => each.key === key)
    if (!at) return
    const choice = found && closingChoice(found, at)
    const known = search.getState().kinds.find(({ kind }) => kind === choice?.kind)
    if (choice && known) {
      insert(view, at, { kind: choice.kind, id: choice.id, show: known.shows[0].key, text: choice.text }, options)
    } else if (choice === undefined) stopAsking(view, at.query, at.from)
  }

  const update = () => {
    const now = stateOf(view)
    const before = last
    last = now
    const { asking } = now
    if (asking !== before.asking) {
      if (asking) search.open(asking.kinds, asking.query)
      // Before the search closes, or it would take the answer along.
      now.closed.filter(({ key }) => key >= before.keys).forEach(settle)
      if (!asking) search.close()
      onAsking(
        asking && {
          query: asking.query,
          clientRect: () => view.coordsAtPos((stateOf(view).asking ?? asking).from),
          insert: (target) => {
            view.focus()
            return insertChosen(view, options, target)
          },
          dismiss: () => stopAsking(view, ''),
        }
      )
    }
  }

  if (['idle', 'failed'].includes(search.getState().kindsStatus)) search.load()
  let { kinds } = search.getState()
  const unsubscribe = search.subscribe(() => {
    const state = search.getState()
    if (state.kinds !== kinds) {
      kinds = state.kinds
      // What was typed may be a mention now that they're known.
      view.dispatch(view.state.tr)
      return
    }
    // A sentence that goes on after a sign isn't a name: stop once nothing is found.
    const nothing = state.groups.every(
      ({ stale, results, values }) => !stale && results.length === 0 && Object.keys(values).length === 0
    )
    if (nothing && /\s/.test(state.query)) stopAsking(view, state.query)
  })
  update()

  return {
    update,
    destroy() {
      unsubscribe()
      search.close()
      if (last.asking) onAsking(null)
    },
  }
}

/**
 * Asks for a reference where its kind's opening is typed, and puts it in: with Enter or Tab, with a click
 * through `onAsking`, or by typing the closing after an exact match. A text its kind declares as typed
 * becomes one as well, when the search has `typed`. It needs the `Reference` node beside
 * it, and does nothing without a `search`.
 */
export const ReferencePicker = Extension.create<ReferencePickerOptions>({
  name: 'referencePicker',
  // Before the editor's own Enter, Tab and arrows.
  priority: 1100,

  addOptions() {
    return { search: null, onAsking: () => {}, onResolved: () => {}, onFilterInput: () => {} }
  },

  addProseMirrorPlugins() {
    const { editor } = this
    const { search, onAsking, onResolved, onFilterInput } = this.options
    if (!search) return []
    if (!editor.schema.nodes.reference) throw new Error('ReferencePicker needs the Reference node among the extensions')
    const options = { search, onAsking, onResolved, onFilterInput }
    return [
      new Plugin<PickerState>({
        key: pickerKey,
        state: { init: () => EMPTY, apply: (tr, before) => advance(tr, before, search, editor.isEditable) },
        view: (view) => pickerView(view, options),
        props: { handleKeyDown: (view, event) => handleKey(view, event, options) },
      }),
      ...typedPlugin(search, onResolved, (state) => pickerKey.getState(state)!.asking),
    ]
  },
})
