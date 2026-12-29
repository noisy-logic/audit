import { Extension } from "@tiptap/core"
import type { Node as PmNode } from "@tiptap/pm/model"
import { Plugin, PluginKey } from "@tiptap/pm/state"
import { Decoration, DecorationSet } from "@tiptap/pm/view"

/**
 * A callout with a title and nothing under it holds one empty line, which the schema needs as a
 * place to write. As in Obsidian, that line shows only while the caret is in the callout: drawn
 * elsewhere, a callout with only a title stood one empty line taller than its title.
 */
const key = new PluginKey<ReadonlyArray<number>>("calloutBlank")

/** Positions of the top-level titled callouts whose only block is an empty paragraph. */
const blankCallouts = (doc: PmNode): ReadonlyArray<number> => {
  const found: number[] = []
  doc.forEach((node, offset) => {
    if (node.type.name !== "callout" || node.attrs["title"] == null) return
    const only = node.firstChild
    if (node.childCount === 1 && only?.type.name === "paragraph" && only.content.size === 0)
      found.push(offset)
  })
  return found
}

export const CalloutBlank = Extension.create({
  name: "calloutBlank",
  addProseMirrorPlugins() {
    return [
      new Plugin<ReadonlyArray<number>>({
        key,
        state: {
          init: (_config, state) => blankCallouts(state.doc),
          apply: (tr, previous) => (tr.docChanged ? blankCallouts(tr.doc) : previous),
        },
        props: {
          decorations: (state) => {
            const positions = key.getState(state) ?? []
            if (positions.length === 0) return DecorationSet.empty
            const { from, to } = state.selection
            const decorations: Decoration[] = []
            for (const pos of positions) {
              const node = state.doc.nodeAt(pos)
              if (node === null) continue
              const end = pos + node.nodeSize
              if (from < end && to > pos) continue
              decorations.push(Decoration.node(pos, end, { "data-blank": "" }))
            }
            return DecorationSet.create(state.doc, decorations)
          },
        },
      }),
    ]
  },
})
