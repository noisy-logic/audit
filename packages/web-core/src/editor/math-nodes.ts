import { InputRule, type Editor, type NodeViewRenderer } from "@tiptap/core"
import type { Node as PmNode, NodeType } from "@tiptap/pm/model"
import { NodeSelection, Selection, type Transaction } from "@tiptap/pm/state"
import { MathBlock, MathInline } from "@audit/editor/extensions"

/** Asks a formula's node view to open its source; sent by Enter on a selected formula. */
export const MATH_EDIT_EVENT = "audit:math-edit"
/**
 * `$x^2$` typed in text. As in the Markdown dialect, the TeX may not start or end with a space
 * (`$5 and $6` stays text) and `$$` or an escaped `\$` does not open a formula.
 */
const INLINE_MATH = /(?:^|[^$\\])\$([^\s$](?:[^$]*[^\s$])?)\$$/

/** `$$x^2$$` typed as a whole paragraph. */
const BLOCK_MATH = /^\$\$([^$]+)\$\$$/

/** `$$` and a space, or `$$` and Enter, opens an empty display formula. */
const BLOCK_OPENER = /^\$\$\s$/

/** The TeX of a formula node. */
export const latexOf = (node: PmNode): string => {
  const value: unknown = node.attrs["latex"]
  return typeof value === "string" ? value : ""
}

/**
 * Replaces the paragraph around `pos` with a display formula, in `tr`. An empty formula is left
 * selected (its view opens the source); otherwise the caret moves into the block after it, which
 * is created when there is none. `false` when the paragraph cannot become a formula there.
 */
const toMathBlock = (tr: Transaction, pos: number, type: NodeType, latex: string): boolean => {
  const $pos = tr.doc.resolve(pos)
  const index = $pos.index(-1)
  if ($pos.parent.type.name !== "paragraph") return false
  if (!$pos.node(-1).canReplaceWith(index, index + 1, type)) return false
  const formulaAt = $pos.before()
  tr.replaceWith(formulaAt, $pos.after(), type.create({ latex }))
  if (latex === "") {
    tr.setSelection(NodeSelection.create(tr.doc, formulaAt))
    return true
  }
  const after = formulaAt + (tr.doc.nodeAt(formulaAt)?.nodeSize ?? 0)
  if (tr.doc.resolve(after).nodeAfter?.isTextblock !== true) {
    const paragraph = tr.doc.type.schema.nodes["paragraph"]
    if (paragraph !== undefined) tr.insert(after, paragraph.create())
  }
  tr.setSelection(Selection.near(tr.doc.resolve(after + 1)))
  return true
}

/** Moves the caret just past the formula at `getPos()` and gives the editor focus back. */
/** Moves the caret just past the formula at `pos` and gives the editor focus back. */
export const leaveFormula = (editor: Editor, pos: number | undefined, size: number): void => {
  if (typeof pos !== "number") return
  editor
    .chain()
    .focus()
    .command(({ tr }) => {
      tr.setSelection(Selection.near(tr.doc.resolve(Math.min(pos + size, tr.doc.content.size))))
      return true
    })
    .run()
}

/** Enter on a selected formula opens its source (`MATH_EDIT_EVENT` on its `[data-math-view]`). */
const editSelected = (editor: Editor): boolean => {
  const { selection } = editor.state
  if (!(selection instanceof NodeSelection) || !editor.isEditable) return false
  const name = selection.node.type.name
  if (name !== "mathInline" && name !== "mathBlock") return false
  const dom = editor.view.nodeDOM(selection.from)
  const view = dom instanceof HTMLElement ? dom.querySelector("[data-math-view]") : null
  if (view === null) return false
  view.dispatchEvent(new CustomEvent(MATH_EDIT_EVENT))
  return true
}

/**
 * The formula nodes with their input rules and keys, drawn by the interface's node views (without
 * one, by the schema's HTML).
 */
export const mathNodes = (views: {
  readonly inline?: NodeViewRenderer | undefined
  readonly block?: NodeViewRenderer | undefined
}) => {
  const { inline, block } = views
  return {
    /** Inline formulas and the `$x$` input rule. */
    mathInlineNode: MathInline.extend({
      ...(inline === undefined ? {} : { addNodeView: () => inline }),
      addInputRules() {
        return [
          new InputRule({
            find: INLINE_MATH,
            handler: ({ state, range, match }) => {
              const latex = match[1] ?? ""
              // The range ends after the typed closing `$`; the prefix character is kept.
              const from = range.to - latex.length - 2
              state.tr.replaceWith(from, range.to, this.type.create({ latex }))
            },
          }),
        ]
      },
    }),
    /** Display formulas, the `$$` input rules and Enter to open one. */
    mathBlockNode: MathBlock.extend({
      ...(block === undefined ? {} : { addNodeView: () => block }),
      addInputRules() {
        return [
          new InputRule({
            find: BLOCK_MATH,
            handler: ({ state, range, match }) => {
              const latex = (match[1] ?? "").trim()
              if (latex === "" || !toMathBlock(state.tr, range.from, this.type, latex)) return null
            },
          }),
          new InputRule({
            find: BLOCK_OPENER,
            handler: ({ state, range }) => {
              if (!toMathBlock(state.tr, range.from, this.type, "")) return null
            },
          }),
        ]
      },
      addKeyboardShortcuts() {
        return {
          Enter: ({ editor }) => {
            if (editSelected(editor)) return true
            const { state, view } = editor
            const { $from, empty } = state.selection
            if (!empty || $from.parent.textContent !== "$$" || $from.parentOffset !== 2)
              return false
            const tr = state.tr
            if (!toMathBlock(tr, $from.pos, this.type, "")) return false
            view.dispatch(tr.scrollIntoView())
            return true
          },
        }
      },
    }),
  }
}
