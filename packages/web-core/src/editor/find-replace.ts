import { Extension } from "@tiptap/core"
import type { Node as ProseMirrorNode } from "@tiptap/pm/model"
import { Plugin, PluginKey, TextSelection, type EditorState } from "@tiptap/pm/state"
import { Decoration, DecorationSet } from "@tiptap/pm/view"

export interface FindRange {
  readonly from: number
  readonly to: number
}

export interface FindState {
  readonly query: string
  readonly caseSensitive: boolean
  readonly matches: ReadonlyArray<FindRange>
  /** Index of the current match in `matches`, or -1. */
  readonly current: number
  readonly decorations: DecorationSet
}

export const findKey = new PluginKey<FindState>("findReplace")

const EMPTY: FindState = {
  query: "",
  caseSensitive: false,
  matches: [],
  current: -1,
  decorations: DecorationSet.empty,
}

/** One character stands for every inline leaf (a chip, an image), so offsets map to positions. */
const LEAF = "\ufffc"

/**
 * Text as find compares it: accents dropped (`cafe` finds `café`, as Obsidian 1.16 does) and,
 * unless case matters, lower-cased; `source[i]` is the index in the original of folded char `i`.
 */
const fold = (raw: string, caseSensitive: boolean) => {
  let text = ""
  const source: number[] = []
  for (let index = 0; index < raw.length; index++) {
    const char = raw[index] ?? ""
    const base = char.normalize("NFD").replace(/\p{M}/gu, "")
    const folded = caseSensitive ? base : base.toLocaleLowerCase()
    for (let at = 0; at < folded.length; at++) source.push(index)
    text += folded
  }
  return { text, source }
}

const MARK = /\p{M}/u

/**
 * Every match of `query` in the text blocks of `doc`, in document order. A match takes the
 * combining marks after its last letter, so replacing `cafe` in a decomposed `café` drops the accent.
 */
export const findMatches = (
  doc: ProseMirrorNode,
  query: string,
  caseSensitive: boolean,
): ReadonlyArray<FindRange> => {
  if (query === "") return []
  const needle = fold(query, caseSensitive).text
  if (needle === "") return []
  const out: FindRange[] = []
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true
    const raw = node.textBetween(0, node.content.size, undefined, LEAF)
    const { text, source } = fold(raw, caseSensitive)
    let at = text.indexOf(needle)
    while (at !== -1) {
      const start = source[at] ?? 0
      let end = (source[at + needle.length - 1] ?? start) + 1
      while (end < raw.length && MARK.test(raw[end] ?? "")) end++
      out.push({ from: pos + 1 + start, to: pos + 1 + end })
      at = text.indexOf(needle, at + needle.length)
    }
    return false
  })
  return out
}

const decorate = (
  doc: ProseMirrorNode,
  matches: ReadonlyArray<FindRange>,
  current: number,
): DecorationSet =>
  DecorationSet.create(
    doc,
    matches.map((match, index) =>
      Decoration.inline(match.from, match.to, {
        class: index === current ? "find-match find-match-current" : "find-match",
      }),
    ),
  )

/** The match at or after `pos`, wrapping to the first. */
const nearest = (matches: ReadonlyArray<FindRange>, pos: number) => {
  if (matches.length === 0) return -1
  const index = matches.findIndex((match) => match.from >= pos)
  return index === -1 ? 0 : index
}

interface FindMeta {
  readonly query?: string
  readonly caseSensitive?: boolean
  readonly current?: number
}

const build = (
  state: EditorState | { readonly doc: ProseMirrorNode; readonly selection: { from: number } },
  query: string,
  caseSensitive: boolean,
  current: number | undefined,
): FindState => {
  const matches = findMatches(state.doc, query, caseSensitive)
  const index =
    current === undefined
      ? nearest(matches, state.selection.from)
      : Math.min(current, matches.length - 1)
  return {
    query,
    caseSensitive,
    matches,
    current: index,
    decorations: decorate(state.doc, matches, index),
  }
}

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    findReplace: {
      /** Highlights every match of `query`; an empty query clears the highlights. */
      setFindQuery: (query: string, caseSensitive?: boolean) => ReturnType
      /** Selects the next (`1`) or previous (`-1`) match and scrolls to it. */
      findStep: (step: 1 | -1) => ReturnType
      /** Replaces the current match and moves on to the next one. */
      replaceMatch: (replacement: string) => ReturnType
      /** Replaces every match, as one undoable change. */
      replaceAllMatches: (replacement: string) => ReturnType
    }
  }
}

/**
 * Find and replace inside a note, as Obsidian's Ctrl/⌘+F and Ctrl/⌘+H: every match is highlighted,
 * the current one more strongly; matches follow edits, including collaborators'.
 */
export const FindReplace = Extension.create({
  name: "findReplace",

  addCommands() {
    return {
      setFindQuery:
        (query, caseSensitive = false) =>
        ({ tr, dispatch }) => {
          if (dispatch) dispatch(tr.setMeta(findKey, { query, caseSensitive } satisfies FindMeta))
          return true
        },
      findStep:
        (step) =>
        ({ state, tr, dispatch }) => {
          const find = findKey.getState(state)
          if (find === undefined || find.matches.length === 0) return false
          const count = find.matches.length
          const index = (find.current + step + count) % count
          const match = find.matches[index]
          if (match === undefined) return false
          if (dispatch) {
            dispatch(
              tr
                .setSelection(TextSelection.create(tr.doc, match.from, match.to))
                .setMeta(findKey, { current: index } satisfies FindMeta)
                .scrollIntoView(),
            )
          }
          return true
        },
      replaceMatch:
        (replacement) =>
        ({ editor, state, tr, dispatch }) => {
          const find = findKey.getState(state)
          const match = find?.matches[find.current]
          if (!editor.isEditable || find === undefined || match === undefined) return false
          if (dispatch) {
            tr.insertText(replacement, match.from, match.to)
            const next = nearest(
              findMatches(tr.doc, find.query, find.caseSensitive),
              match.from + replacement.length,
            )
            dispatch(
              tr
                .setMeta(findKey, { current: Math.max(next, 0) } satisfies FindMeta)
                .scrollIntoView(),
            )
          }
          return true
        },
      replaceAllMatches:
        (replacement) =>
        ({ editor, state, tr, dispatch }) => {
          const find = findKey.getState(state)
          if (!editor.isEditable || find === undefined || find.matches.length === 0) return false
          if (dispatch) {
            for (const match of find.matches.toReversed()) {
              tr.insertText(replacement, match.from, match.to)
            }
            dispatch(tr)
          }
          return true
        },
    }
  },

  addProseMirrorPlugins() {
    return [
      new Plugin<FindState>({
        key: findKey,
        state: {
          init: () => EMPTY,
          apply: (tr, previous, _old, next) => {
            const meta: FindMeta | undefined = tr.getMeta(findKey)
            if (meta !== undefined) {
              const query = meta.query ?? previous.query
              const caseSensitive = meta.caseSensitive ?? previous.caseSensitive
              if (query === "") return EMPTY
              return build(
                next,
                query,
                caseSensitive,
                meta.query === undefined ? meta.current : undefined,
              )
            }
            if (previous.query === "" || !tr.docChanged) return previous
            return build(next, previous.query, previous.caseSensitive, previous.current)
          },
        },
        props: {
          decorations: (state) => findKey.getState(state)?.decorations ?? DecorationSet.empty,
        },
      }),
    ]
  },
})
