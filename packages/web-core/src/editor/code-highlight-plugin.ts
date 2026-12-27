/**
 * Code colours in the editor: decorations over code blocks in the grammars there are, redrawn once a
 * grammar loads (`code-highlight.ts`). The read-only renderer uses the grammars without TipTap.
 */
import { Extension } from "@tiptap/core"
import type { Node as PmNode } from "@tiptap/pm/model"
import { Plugin, PluginKey } from "@tiptap/pm/state"
import { Decoration, DecorationSet } from "@tiptap/pm/view"
import { codeGrammar, loadedGrammar, loadGrammar, type CodeToken } from "./code-highlight.ts"

const key = new PluginKey<DecorationSet>("codeHighlight")
const LOADED = "codeHighlightLoaded"

/** Tokens by code block node: an unchanged block keeps its node, so typing elsewhere costs nothing. */
const cache = new WeakMap<PmNode, ReadonlyArray<CodeToken>>()

const decorate = (doc: PmNode, request: (grammar: string) => void): DecorationSet => {
  const decorations: Decoration[] = []
  doc.descendants((node, pos) => {
    if (node.type.name !== "codeBlock") return !node.isTextblock
    const language = node.attrs["language"]
    const grammar = typeof language === "string" ? codeGrammar(language) : null
    if (grammar === null) return false
    const colour = loadedGrammar(grammar)
    if (colour === undefined) {
      request(grammar)
      return false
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
    return false
  })
  return decorations.length === 0 ? DecorationSet.empty : DecorationSet.create(doc, decorations)
}

/** Colours code blocks in the grammars there are. */
export const CodeHighlight = Extension.create({
  name: "codeHighlight",

  addProseMirrorPlugins() {
    // Grammars this editor asked for; a load dispatches once to redraw.
    let wanted = new Set<string>()
    return [
      new Plugin<DecorationSet>({
        key,
        state: {
          init: (_config, state) => decorate(state.doc, (grammar) => wanted.add(grammar)),
          apply: (tr, previous, _old, next) =>
            tr.docChanged || tr.getMeta(LOADED) === true
              ? decorate(next.doc, (grammar) => wanted.add(grammar))
              : previous,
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
