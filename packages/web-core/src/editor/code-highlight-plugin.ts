/**
 * Code colours in the editor: decorations over code blocks in the grammars there are, redrawn once a
 * grammar loads (`code-highlight.ts`). The read-only renderer uses the grammars without TipTap.
 */
import { Extension } from "@tiptap/core"
import type { Node as PmNode } from "@tiptap/pm/model"
import { Plugin, PluginKey, type Transaction } from "@tiptap/pm/state"
import { Decoration, DecorationSet } from "@tiptap/pm/view"
import { changedRanges } from "./changed-ranges.ts"
import { codeGrammar, loadedGrammar, loadGrammar, type CodeToken } from "./code-highlight.ts"

const key = new PluginKey<DecorationSet>("codeHighlight")
const LOADED = "codeHighlightLoaded"

/** Tokens by code block node: an unchanged block keeps its node, so redrawing it costs nothing. */
const cache = new WeakMap<PmNode, ReadonlyArray<CodeToken>>()

/** The colours of the code block `node` at `pos`, in `decorations`; asks for a missing grammar. */
const colourBlock = (
  node: PmNode,
  pos: number,
  decorations: Decoration[],
  request: (grammar: string) => void,
) => {
  const language = node.attrs["language"]
  const grammar = typeof language === "string" ? codeGrammar(language) : null
  if (grammar === null) return
  const colour = loadedGrammar(grammar)
  if (colour === undefined) {
    request(grammar)
    return
  }
  let tokens = cache.get(node)
  if (tokens === undefined) {
    tokens = colour(node.textContent)
    cache.set(node, tokens)
  }
  for (const token of tokens) {
    decorations.push(
      Decoration.inline(pos + 1 + token.from, pos + 1 + token.to, { class: token.classes }),
    )
  }
}

/** The textblocks of `doc` between `from` and `to`, with their positions. */
const textblocksIn = (doc: PmNode, from: number, to: number) => {
  const blocks: Array<{ readonly node: PmNode; readonly pos: number }> = []
  doc.nodesBetween(from, to, (node, pos) => {
    if (node.isTextblock) blocks.push({ node, pos })
    return !node.isTextblock
  })
  return blocks
}

const decorate = (doc: PmNode, request: (grammar: string) => void): DecorationSet => {
  const decorations: Decoration[] = []
  for (const { node, pos } of textblocksIn(doc, 0, doc.content.size))
    if (node.type.name === "codeBlock") colourBlock(node, pos, decorations, request)
  return decorations.length === 0 ? DecorationSet.empty : DecorationSet.create(doc, decorations)
}

/**
 * The colours after `tr`: the previous ones moved along, and only the code blocks the change
 * touched coloured again (and any other block it touched cleared). Typing outside code costs a mapping.
 */
const redraw = (
  tr: Transaction,
  previous: DecorationSet,
  request: (grammar: string) => void,
): DecorationSet => {
  let set = previous.map(tr.mapping, tr.doc)
  const size = tr.doc.content.size
  const seen = new Set<number>()
  for (const [from, to] of changedRanges(tr).after) {
    for (const { node, pos } of textblocksIn(tr.doc, Math.max(0, from), Math.min(to, size))) {
      if (seen.has(pos)) continue
      seen.add(pos)
      // A block that stopped being code loses its colours too.
      set = set.remove(set.find(pos, pos + node.nodeSize))
      if (node.type.name !== "codeBlock") continue
      const decorations: Decoration[] = []
      colourBlock(node, pos, decorations, request)
      if (decorations.length > 0) set = set.add(tr.doc, decorations)
    }
  }
  return set
}

/** Colours code blocks in the grammars there are. */
export const CodeHighlight = Extension.create({
  name: "codeHighlight",

  addProseMirrorPlugins() {
    // Grammars this editor asked for; a load dispatches once to redraw.
    let wanted = new Set<string>()
    const request = (grammar: string) => wanted.add(grammar)
    return [
      new Plugin<DecorationSet>({
        key,
        state: {
          init: (_config, state) => decorate(state.doc, request),
          apply: (tr, previous) => {
            if (tr.getMeta(LOADED) === true) return decorate(tr.doc, request)
            return tr.docChanged ? redraw(tr, previous, request) : previous
          },
        },
        view: (view) => {
          let live = true
          const loadWanted = () => {
            if (wanted.size === 0) return
            const grammars = wanted
            wanted = new Set()
            for (const grammar of grammars) {
              void loadGrammar(grammar).then((colour) => {
                if (colour !== null && live && !view.isDestroyed) {
                  view.dispatch(view.state.tr.setMeta(LOADED, true))
                }
              })
            }
          }
          loadWanted()
          return {
            update: loadWanted,
            destroy: () => {
              live = false
            },
          }
        },
        props: { decorations: (state) => key.getState(state) },
      }),
    ]
  },
})
