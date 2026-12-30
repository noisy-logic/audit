/**
 * The bar on top of a code block in the editor, as the saved text draws it (`CodeView`): the
 * block's language (a field while editing, a label while reading) and Copy. Alt+F10 in the block
 * reaches its field (`table-menu.tsx`), so neither control is a stop of the page's Tab order;
 * Escape, Enter and Tab go back to the text.
 */
import { iconButton } from "@audit/kit/recipes.ts"
import { changedRanges, textblocksIn } from "@audit/web-core/editor/changed-ranges"
import { t } from "@lingui/core/macro"
import { Extension } from "@tiptap/core"
import type { Node as PmNode } from "@tiptap/pm/model"
import { Plugin, PluginKey, type Transaction } from "@tiptap/pm/state"
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view"
import Copy from "lucide-solid/icons/copy"
import { createRoot } from "solid-js"
import { copyCode } from "./blocks.tsx"

const key = new PluginKey<DecorationSet>("codeBar")

// Drawn here rather than with the kit's `iconCopies`: importing that from the editor regrouped the
// pages' shared files and put 2 KB more on the Projects page.
const copyIcon = () =>
  createRoot((dispose) => {
    const svg = Copy({ size: 14, "aria-hidden": "true" }) as Node
    dispose()
    return svg
  })

const languageOf = (node: PmNode): string => {
  const language: unknown = node.attrs["language"]
  return typeof language === "string" ? language : ""
}

/** The bar of the code block whose content starts at `getPos()`. */
const drawBar = (view: EditorView, getPos: () => number | undefined, language: string) => {
  const block = () => {
    const at = getPos()
    return at === undefined ? null : { pos: at - 1, node: view.state.doc.nodeAt(at - 1) }
  }
  const root = document.createElement("span")
  root.className = "rich-code-bar"
  root.dataset["language"] = language
  const input = document.createElement("input")
  input.className = "rich-code-input"
  input.tabIndex = -1
  input.value = language
  input.placeholder = t`Code language`
  input.spellcheck = false
  input.setAttribute("autocapitalize", "off")
  input.setAttribute("aria-label", t`Code language`)
  const apply = () => {
    const now = block()
    // The fence's info string ends at a space, and a backtick would end the fence.
    const value = input.value.trim().replace(/[\s`]+/g, "-")
    if (now?.node?.type.name !== "codeBlock" || value === languageOf(now.node) || !view.editable)
      return
    view.dispatch(view.state.tr.setNodeAttribute(now.pos, "language", value === "" ? null : value))
  }
  // A language is replaced more often than added to.
  input.addEventListener("focus", () => input.select())
  input.addEventListener("change", apply)
  const copy = document.createElement("button")
  copy.type = "button"
  copy.tabIndex = -1
  copy.className = iconButton("ghost", "sm")
  copy.setAttribute("aria-label", t`Copy code`)
  copy.title = t`Copy code`
  copy.append(copyIcon())
  copy.addEventListener("click", () => void copyCode(block()?.node?.textContent ?? ""))
  root.addEventListener("keydown", (event) => {
    if (event.key === "Tab" && event.target === input && !event.shiftKey) {
      event.preventDefault()
      copy.focus()
      return
    }
    if (event.key === "Enter" && event.target === input && !event.isComposing) apply()
    else if (event.key === "Escape") input.value = language
    else if (event.key !== "Tab" || event.target === input) return
    event.preventDefault()
    view.focus()
  })
  root.append(input, copy)
  return root
}

const barOf = (node: PmNode, pos: number) => {
  const language = languageOf(node)
  return Decoration.widget(pos + 1, (view, getPos) => drawBar(view, getPos, language), {
    // Before the caret at the code's start, so typing there goes after it.
    side: -1,
    key: `code-bar:${language}`,
    ignoreSelection: true,
    stopEvent: () => true,
  })
}

const decorate = (doc: PmNode): DecorationSet => {
  const bars: Decoration[] = []
  for (const { node, pos } of textblocksIn(doc, 0, doc.content.size))
    if (node.type.name === "codeBlock") bars.push(barOf(node, pos))
  return bars.length === 0 ? DecorationSet.empty : DecorationSet.create(doc, bars)
}

/** The bars after `tr`: moved along, and drawn again only for the blocks it touched. */
const redraw = (tr: Transaction, previous: DecorationSet): DecorationSet => {
  let set = previous.map(tr.mapping, tr.doc)
  const size = tr.doc.content.size
  const seen = new Set<number>()
  for (const [from, to] of changedRanges(tr).after) {
    for (const { node, pos } of textblocksIn(tr.doc, Math.max(0, from), Math.min(to, size))) {
      if (seen.has(pos)) continue
      seen.add(pos)
      set = set.remove(set.find(pos, pos + node.nodeSize))
      if (node.type.name === "codeBlock") set = set.add(tr.doc, [barOf(node, pos)])
    }
  }
  return set
}

/** Draws the bar of every code block. */
export const CodeBar = Extension.create({
  name: "codeBar",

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
