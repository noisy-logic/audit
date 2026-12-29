import { Extension } from "@tiptap/core"
import { t } from "@lingui/core/macro"
import type { Node as PmNode } from "@tiptap/pm/model"
import {
  Plugin,
  PluginKey,
  Selection,
  TextSelection,
  type EditorState,
  type Transaction,
} from "@tiptap/pm/state"
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view"
import { changedRanges, textblocksIn } from "./changed-ranges.ts"
import { isDark, renderDiagram } from "./mermaid.ts"

/** Plugin state: the drawn diagrams and what they were drawn for. */
interface PreviewState {
  /** The editor has focus. */
  readonly focused: boolean
  /** The editor was editable when `decorations` were drawn. */
  readonly editable: boolean
  /** Where the diagram holding the selection starts, when it shows its source. */
  readonly open: number | null
  readonly decorations: DecorationSet
}

const key = new PluginKey<PreviewState>("mermaidPreview")

const isDiagram = (node: PmNode) =>
  node.type.name === "codeBlock" && node.attrs["language"] === "mermaid"

/** Whether the caret (or the whole selection) is inside the block at `pos`. */
const holdsSelection = (state: EditorState, pos: number, node: PmNode) =>
  state.selection.from > pos && state.selection.to < pos + node.nodeSize

/** Puts the caret at the start of the block's source, or just after the block. */
const moveCaret = (view: EditorView, getPos: () => number | undefined, into: boolean) => {
  const pos = getPos()
  if (pos === undefined) return
  // The widget sits right after its block: the block ends at `pos`.
  const block = view.state.doc.resolve(pos).nodeBefore
  if (block === null) return
  const start = pos - block.nodeSize
  const { tr } = view.state
  tr.setSelection(
    into ? TextSelection.create(tr.doc, start + 1) : Selection.near(tr.doc.resolve(pos)),
  )
  view.dispatch(tr.scrollIntoView())
  view.focus()
}

/**
 * The diagram (or, while editing its source, only the toggle) shown right after a Mermaid block,
 * at `at`, the block's end.
 */
const preview = (at: number, source: string, editing: boolean, editable: boolean) =>
  Decoration.widget(
    at,
    (view, getPos) => {
      const root = document.createElement("div")
      root.className = "mermaid-preview"
      root.contentEditable = "false"
      if (editable) {
        const toggle = document.createElement("button")
        toggle.type = "button"
        toggle.className = "mermaid-toggle"
        toggle.textContent = editing ? t`Show diagram` : t`Edit diagram source`
        toggle.addEventListener("mousedown", (event) => event.preventDefault())
        toggle.addEventListener("click", () => moveCaret(view, getPos, !editing))
        root.append(toggle)
      }
      if (editing) return root
      const diagram = document.createElement("div")
      diagram.className = "mermaid-diagram"
      root.append(diagram)
      if (editable) diagram.addEventListener("click", () => moveCaret(view, getPos, true))
      void renderDiagram(source, isDark()).then((result) => {
        if ("svg" in result) {
          // Mermaid "strict" output, sanitised by `renderDiagram`; the SVG carries its own roles.
          diagram.innerHTML = result.svg
          return
        }
        diagram.dataset["mermaidError"] = ""
        diagram.textContent = t`This diagram could not be drawn: ${result.error}`
      })
      return root
    },
    {
      // Belongs to the block before it: goes with that block when it is deleted, and stays with
      // it when a block is put in after it.
      side: -1,
      // Same source and mode: ProseMirror keeps the drawn diagram instead of drawing it again.
      key: `mermaid:${editing ? "edit" : "view"}:${editable ? "rw" : "ro"}:${source}`,
      ignoreSelection: true,
      stopEvent: () => true,
    },
  )

/** A diagram's decorations: its source hidden unless `open`, and the preview after it. */
const decorateBlock = (
  node: PmNode,
  pos: number,
  open: boolean,
  editable: boolean,
  into: Decoration[],
) => {
  const source = node.textContent
  if (source.trim() === "") return
  const end = pos + node.nodeSize
  if (!open) into.push(Decoration.node(pos, end, { class: "mermaid-source-hidden" }))
  into.push(preview(end, source, open, editable))
}

/** Where the diagram holding the whole selection starts, if one does: its source shows. */
const openDiagram = (state: EditorState): number | null => {
  const { $from } = state.selection
  const block = $from.parent
  if (!isDiagram(block)) return null
  const pos = $from.before()
  return holdsSelection(state, pos, block) ? pos : null
}

/** Every diagram of the document drawn again: on a change of focus, mode or open diagram. */
const decorate = (doc: PmNode, open: number | null, editable: boolean): DecorationSet => {
  const decorations: Decoration[] = []
  doc.descendants((node, pos) => {
    if (isDiagram(node)) decorateBlock(node, pos, pos === open, editable, decorations)
    return !node.isTextblock
  })
  return decorations.length === 0 ? DecorationSet.empty : DecorationSet.create(doc, decorations)
}

/**
 * The diagrams after `tr`: the previous ones moved along, and only the blocks the change touched
 * drawn again. Typing outside a diagram costs a mapping, however long the document.
 */
const redraw = (
  tr: Transaction,
  previous: DecorationSet,
  open: number | null,
  editable: boolean,
): DecorationSet => {
  let set = previous.map(tr.mapping, tr.doc)
  const size = tr.doc.content.size
  const seen = new Set<number>()
  for (const [from, to] of changedRanges(tr).after) {
    for (const { node, pos } of textblocksIn(tr.doc, Math.max(0, from), Math.min(to, size))) {
      if (seen.has(pos)) continue
      seen.add(pos)
      // The block's own decorations (its hidden source, the preview at its end), not the preview
      // of the block before it nor the hidden source of the one after.
      const blockEnd = pos + node.nodeSize
      set = set.remove(
        set
          .find(pos, blockEnd)
          .filter(
            (decoration) =>
              decoration.to > pos && (decoration.from < blockEnd || decoration.to === blockEnd),
          ),
      )
      if (!isDiagram(node)) continue
      const decorations: Decoration[] = []
      decorateBlock(node, pos, pos === open, editable, decorations)
      if (decorations.length > 0) set = set.add(tr.doc, decorations)
    }
  }
  return set
}

/**
 * Mermaid code blocks show their diagram: the source is hidden until the caret enters the block
 * (click the diagram or its "Edit diagram source", or move into it), and comes back as a diagram
 * when the caret or the focus leaves ("Show diagram"). A document opening with its caret in a
 * diagram still shows the diagram. Read-only editors show only the diagram. Not used in chat.
 */
export const MermaidPreview = Extension.create({
  name: "mermaidPreview",
  addProseMirrorPlugins() {
    const { editor } = this
    const focusChanged = (view: EditorView, focused: boolean) => {
      if (key.getState(view.state)?.focused !== focused)
        view.dispatch(view.state.tr.setMeta(key, focused))
      return false
    }
    /** The decorations for a mode the editor switched to without a transaction (`setEditable`). */
    let redrawn: { readonly of: PreviewState; readonly decorations: DecorationSet } | undefined
    return [
      new Plugin<PreviewState>({
        key,
        state: {
          // The view is not there yet: drawn read-only, and again once it says otherwise.
          init: (_config, state) => ({
            focused: false,
            editable: false,
            open: null,
            decorations: decorate(state.doc, null, false),
          }),
          apply: (tr, previous, _old, state) => {
            const focused = (tr.getMeta(key) as boolean | undefined) ?? previous.focused
            const editable = editor.isEditable
            const open = focused && editable ? openDiagram(state) : null
            if (
              focused === previous.focused &&
              editable === previous.editable &&
              open === (previous.open === null ? null : tr.mapping.map(previous.open))
            ) {
              if (!tr.docChanged) return open === previous.open ? previous : { ...previous, open }
              return {
                focused,
                editable,
                open,
                decorations: redraw(tr, previous.decorations, open, editable),
              }
            }
            return { focused, editable, open, decorations: decorate(state.doc, open, editable) }
          },
        },
        props: {
          decorations(state) {
            const current = key.getState(state)
            if (current === undefined) return null
            const editable = editor.isEditable
            if (current.editable === editable) return current.decorations
            if (redrawn?.of !== current) {
              const open = current.focused && editable ? openDiagram(state) : null
              redrawn = { of: current, decorations: decorate(state.doc, open, editable) }
            }
            return redrawn.decorations
          },
          handleDOMEvents: {
            focus: (view) => focusChanged(view, true),
            blur: (view) => focusChanged(view, false),
          },
        },
      }),
    ]
  },
})
