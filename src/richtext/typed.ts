// Texts that become a reference by themselves ("ORD-10"): finding them where the writer typed or pasted,
// and replacing them once isik has said what they are. `ReferencePicker` adds this.
import { closeHistory, isHistoryTransaction } from '@tiptap/pm/history'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import { type EditorState, Plugin, PluginKey, type Transaction } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'

import type { ReferenceKind, ReferenceSearch, ResolvedReference, TypedReference } from './references'

/** What isn't text the writer typed: a node, or code. */
export const GAP = '\ufffc'

const WORD = /[\p{L}\p{M}\p{Nd}]$/u
const DIGIT = /\p{Nd}$/u
// Scripts written without spaces between words, where a sign after a letter is the usual case.
const UNSPACED_SIGN =
  '[\\p{scx=Han}\\p{scx=Hiragana}\\p{scx=Katakana}\\p{scx=Bopomofo}\\p{scx=Thai}\\p{scx=Lao}\\p{scx=Khmer}\\p{scx=Myanmar}\\p{scx=Tibetan}]'
const UNSPACED = new RegExp(`${UNSPACED_SIGN}$`, 'u')

/** Whether what follows `before` would go on the word it ends in. */
export const endsInWord = (before: string) => WORD.test(before) && (DIGIT.test(before) || !UNSPACED.test(before))

// What joins a text to more of the same: ORD-10-5, ORD-10@shop.com, 10.5.
const JOINED_BEFORE = /[_@-]$|\p{Nd}[.,]$/u
const GOES_ON = `(?!(?!${UNSPACED_SIGN})[\\p{L}\\p{M}]|[\\p{Nd}_@-]|[.,]\\p{Nd})`
const WEB_ADDRESS = /:\/\/|www\.|\.\p{L}{2,}\//iu

const compiled = (pattern: string) => {
  try {
    return [new RegExp(`(?:${pattern})${GOES_ON}`, 'uy')]
  } catch {
    // One this browser can't read converts nothing.
    return []
  }
}

export interface TypedText {
  from: number
  to: number
  text: string
}

/** The texts in `text` that a kind declares as typed, each standing by itself, the longest at each place. */
export function matchTyped(text: string, kinds: readonly ReferenceKind[]): TypedText[] {
  const patterns = kinds.flatMap(({ typed }) => typed?.flatMap(({ pattern }) => compiled(pattern)) ?? [])
  const found: TypedText[] = []
  for (let at = 0; text[at]; at++) {
    // Enough to hold the last sign whole.
    const before = text.slice(Math.max(at - 3, 0), at)
    if (endsInWord(before) || JOINED_BEFORE.test(before)) continue
    const [match] = patterns
      .map((pattern) => {
        pattern.lastIndex = at
        return pattern.exec(text)?.[0] ?? ''
      })
      .sort((a, b) => b.length - a.length)
    if (!match || match.includes(GAP)) continue
    const word = text.slice(0, at).split(/\s/).pop()!
    if (!WEB_ADDRESS.test(word)) found.push({ from: at, to: at + match.length, text: match })
    at += match.length - 1
  }
  return found
}

/** A block's text, a character for each position. Code is a gap, and so is text under the mark `gap`. */
export function blockText(block: ProseMirrorNode, gap?: string): string {
  let text = ''
  block.forEach((node) => {
    const typed = node.isText && !node.marks.some(({ type }) => type.spec.code || type.name === gap)
    text += typed ? node.text : GAP.repeat(node.nodeSize)
  })
  return text
}

/** What each step of `tr` put in, by its place in the document now. */
function insertedRanges(tr: Transaction): Array<{ from: number; to: number }> {
  // Stryker disable next-line ArrayDeclaration: an entry without a place touches nothing.
  const ranges: Array<{ from: number; to: number }> = []
  tr.mapping.maps.forEach((map, index) => {
    const rest = tr.mapping.slice(index + 1)
    map.forEach((_oldFrom, _oldTo, from, to) => {
      ranges.push({ from: rest.map(from), to: rest.map(to) })
    })
  })
  return ranges
}

export function changedAtCursor(tr: Transaction): boolean {
  return insertedRanges(tr).some(({ to }) => to === tr.selection.from) && !isHistoryTransaction(tr)
}

/** `texts` at their places after `tr`, without those it changed. */
export function standing<T extends TypedText>(texts: readonly T[], { mapping, doc }: Transaction): T[] {
  return texts
    .map((each) => ({ ...each, from: mapping.map(each.from), to: mapping.map(each.to, -1) }))
    .filter(({ from, to, text }) => doc.textBetween(from, to, GAP, GAP) === text)
}

/** The typed texts of the blocks that `from` to `to` touches, where a reference may stand. */
function typedIn(doc: ProseMirrorNode, from: number, to: number, kinds: readonly ReferenceKind[]): TypedText[] {
  const { reference } = doc.type.schema.nodes
  const blocks: Array<{ node: ProseMirrorNode; start: number }> = []
  doc.nodesBetween(from, to, (node, pos) => {
    // Stryker disable next-line ConditionalExpression: any other block is all gaps, only slow to look through.
    if (node.isTextblock) blocks.push({ node, start: pos + 1 })
  })
  return blocks.flatMap(({ node, start }) =>
    matchTyped(blockText(node, 'link'), kinds)
      .filter((at) => {
        const { index } = node.childAfter(at.from)
        return node.canReplaceWith(index, index, reference)
      })
      .map(({ text, ...at }) => ({ from: start + at.from, to: start + at.to, text }))
  )
}

const isSame = (a: TypedText) => (b: TypedText) => a.from === b.from && a.text === b.text

interface TypedState {
  /** Asked about, until the answer comes. */
  asked: Array<TypedText & { key: number }>
  /** Brought back by undo: not asked about again while it stays as it is. */
  kept: TypedText[]
  keys: number
}

const typedKey = new PluginKey<TypedState>()

/** The texts `tr` finished: those it pasted, or the one before the sign just typed. */
function finished(tr: Transaction, kinds: readonly ReferenceKind[]): TypedText[] {
  const event = tr.getMeta('uiEvent')
  const pasted = event === 'paste'
  // A drop isn't typing, and another writer's change isn't in the history.
  if (!pasted && (event || tr.getMeta('addToHistory') === false || !changedAtCursor(tr))) return []
  return insertedRanges(tr).flatMap(({ from, to }) =>
    typedIn(tr.doc, from, to, kinds).filter((each) =>
      pasted ? each.from < to && each.to > from : each.to >= from && each.to < to
    )
  )
}

type Mention = { from: number } | null

function advance(tr: Transaction, before: TypedState, kinds: readonly ReferenceKind[], mention: Mention): TypedState {
  const done: number | undefined = tr.getMeta(typedKey)
  // Stryker disable next-line all: an answered text left here is never answered again, only looked at.
  const asked = standing(before.asked, tr).filter(({ key }) => key !== done)
  const kept = standing(before.kept, tr)
  const next = { ...before, asked, kept }
  if (isHistoryTransaction(tr)) {
    const back = insertedRanges(tr).flatMap(({ from, to }) => typedIn(tr.doc, from, to, kinds))
    return { ...next, kept: [...kept, ...back] }
  }
  const fresh = finished(tr, kinds).filter(
    (each) => !kept.some(isSame(each)) && !(mention && each.from >= mention.from)
  )
  if (fresh.length === 0) return next
  const key = before.keys
  return { ...next, asked: [...asked, ...fresh.map((each) => ({ ...each, key }))], keys: key + 1 }
}

/** Resolves once no composition runs: replacing text under one breaks it. */
async function composed(view: EditorView) {
  while (view.composing) {
    // Stryker disable next-line ObjectLiteral,BooleanLiteral: resolving twice changes nothing.
    await new Promise((resolve) => view.dom.addEventListener('compositionend', resolve, { once: true }))
    // The editor reads what was composed a moment after.
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

/** Puts in what was found for the texts asked about together, all as one undo step. */
function replace(view: EditorView, key: number, matches: TypedReference[], kinds: readonly ReferenceKind[]) {
  const { state } = view
  const { doc, schema, selection, tr } = state
  const put = new Set<TypedReference>()
  for (const at of typedKey.getState(state)!.asked) {
    const match = matches.find(({ text }) => text === at.text)
    if (at.key !== key || !match || !view.editable) continue
    const isInside = (pos: number) => pos > at.from && pos < at.to
    // What follows may have made it something else since, a link or a longer text.
    if (isInside(selection.from) || isInside(selection.to)) continue
    if (!typedIn(doc, at.from, at.to, kinds).some(isSame(at))) continue
    const { kind, id, show, shown } = match
    const attrs = { kind, id, show, text: shown.text }
    const node = schema.nodes.reference.create(attrs, null, doc.resolve(at.from + 1).marks())
    tr.replaceWith(tr.mapping.map(at.from), tr.mapping.map(at.to), node)
    put.add(match)
  }
  tr.setMeta(typedKey, key)
  view.dispatch(put.size > 0 ? closeHistory(tr) : tr)
  if (put.size > 0) view.dispatch(closeHistory(view.state.tr))
  return put
}

/** The plugin, none when the search can't say what a typed text is. `mentionIn` gives the open mention. */
export function typedPlugin(
  search: ReferenceSearch,
  onResolved: (reference: ResolvedReference) => void,
  mentionIn: (state: EditorState) => Mention
): Plugin[] {
  const { findTyped } = search
  if (!findTyped) return []
  const kindsNow = () => search.getState().kinds

  return [
    new Plugin<TypedState>({
      key: typedKey,
      state: {
        // Stryker disable next-line ArrayDeclaration: an entry without a text is dropped at the first change.
        init: () => ({ asked: [], kept: [], keys: 0 }),
        apply: (tr, before, _old, state) => advance(tr, before, kindsNow(), mentionIn(state)),
      },
      view(view) {
        const abort = new AbortController()
        let { keys } = typedKey.getState(view.state)!

        const settle = async (key: number, texts: string[]) => {
          const matches = await findTyped([...new Set(texts)], abort.signal)
          await composed(view)
          if (view.isDestroyed) return
          for (const { kind, id, show, shown } of replace(view, key, matches, kindsNow())) {
            onResolved({ kind, id, show, ...shown, hidden: false })
          }
        }

        return {
          update() {
            const now = typedKey.getState(view.state)!
            for (; keys < now.keys; keys++) {
              const asked = now.asked.filter(({ key }) => key === keys)
              settle(
                keys,
                asked.map(({ text }) => text)
              )
            }
          },
          destroy() {
            // Plugins added to a living editor make this view anew, and what it asked is still wanted.
            queueMicrotask(() => {
              if (view.isDestroyed) abort.abort()
            })
          },
        }
      },
    }),
  ]
}
