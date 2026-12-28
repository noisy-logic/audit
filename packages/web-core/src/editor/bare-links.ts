/**
 * Bare web addresses in the editor read as links, as they do once saved (`rich-text-view.tsx`):
 * decorations drawn as `a.rich-link` over text that is neither a link nor code, so the document
 * (and what the server stores) stays as written. `LinkNavigation` follows them like any link.
 */
import { bareLinks } from "@audit/editor/autolink"
import { isSafeHref } from "@audit/editor/href"
import { Extension } from "@tiptap/core"
import type { Node as PmNode } from "@tiptap/pm/model"
import { Plugin, PluginKey, type Transaction } from "@tiptap/pm/state"
import { Decoration, DecorationSet } from "@tiptap/pm/view"
import { changedRanges, textblocksIn } from "./changed-ranges.ts"

const key = new PluginKey<DecorationSet>("bareLinks")

/** The links of the textblock `block` at `pos`, into `decorations`. */
const linkBlock = (block: PmNode, pos: number, decorations: Decoration[]) => {
  if (block.type.spec.code === true) return
  block.forEach((child, offset) => {
    if (!child.isText || child.text === undefined) return
    if (child.marks.some((mark) => mark.type.name === "link" || mark.type.spec.code === true))
      return
    const start = pos + 1 + offset
    for (const link of bareLinks(child.text)) {
      if (!isSafeHref(link.href)) continue
      decorations.push(
        Decoration.inline(start + link.from, start + link.to, {
          nodeName: "a",
          href: link.href,
          class: "rich-link",
        }),
      )
    }
  })
}

const decorate = (doc: PmNode): DecorationSet => {
  const decorations: Decoration[] = []
  for (const { node, pos } of textblocksIn(doc, 0, doc.content.size))
    linkBlock(node, pos, decorations)
  return decorations.length === 0 ? DecorationSet.empty : DecorationSet.create(doc, decorations)
}

/** After `tr`: the links moved along, and only the textblocks it touched read again. */
const redraw = (tr: Transaction, previous: DecorationSet): DecorationSet => {
  let set = previous.map(tr.mapping, tr.doc)
  const size = tr.doc.content.size
  const seen = new Set<number>()
  for (const [from, to] of changedRanges(tr).after) {
    for (const { node, pos } of textblocksIn(tr.doc, Math.max(0, from), Math.min(to, size))) {
      if (seen.has(pos)) continue
      seen.add(pos)
      set = set.remove(set.find(pos, pos + node.nodeSize))
      const decorations: Decoration[] = []
      linkBlock(node, pos, decorations)
      if (decorations.length > 0) set = set.add(tr.doc, decorations)
    }
  }
  return set
}

/** Draws bare web addresses as links. */
export const BareLinks = Extension.create({
  name: "bareLinks",

  addProseMirrorPlugins() {
    return [
      new Plugin<DecorationSet>({
        key,
        state: {
          init: (_config, state) => decorate(state.doc),
          apply: (tr, previous) => (tr.docChanged ? redraw(tr, previous) : previous),
        },
        props: { decorations: (state) => key.getState(state) },
      }),
    ]
  },
})
