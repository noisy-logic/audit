import { Extension } from "@tiptap/core"
import type { Node as ProseMirrorNode } from "@tiptap/pm/model"
import { NodeSelection, Plugin, PluginKey, TextSelection, type EditorState } from "@tiptap/pm/state"
import type { EditorView } from "@tiptap/pm/view"

/** Attachments a message holds as blocks of their own. */
const ATTACHMENTS: Readonly<Record<string, true>> = { image: true, fileAttachment: true }

/** The attachment the selection holds as a whole, when it holds one. */
const selectedAttachment = (state: EditorState): NodeSelection | null =>
  state.selection instanceof NodeSelection && ATTACHMENTS[state.selection.node.type.name] === true
    ? state.selection
    : null

/**
 * Puts the caret at the start of the text block after `node` at `pos` and the attachments right
 * after it, adding one if none: never an empty line between two attachments.
 */
const caretAfter = (view: EditorView, pos: number, node: ProseMirrorNode) => {
  const tr = view.state.tr
  let after = pos + node.nodeSize
  for (
    let next = tr.doc.resolve(after).nodeAfter;
    next !== null && ATTACHMENTS[next.type.name] === true;
    next = tr.doc.resolve(after).nodeAfter
  ) {
    after += next.nodeSize
  }
  if (tr.doc.resolve(after).nodeAfter?.isTextblock !== true) {
    tr.insert(after, view.state.schema.node("paragraph"))
  }
  view.dispatch(tr.setSelection(TextSelection.create(tr.doc, after + 1)).scrollIntoView())
}

/**
 * An attached file or image is never replaced by what comes next. A click on it puts the caret
 * after it (the card fills its line, so a click to get back into the box often lands on it), and
 * text typed or pasted while it is selected goes after it. Selected with the keyboard, Backspace and
 * Delete still remove it.
 */
export const AttachmentCaret = Extension.create({
  name: "attachmentCaret",

  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: new PluginKey("attachmentCaret"),
        props: {
          handleClickOn: (view, _pos, node, nodePos) => {
            if (ATTACHMENTS[node.type.name] !== true) return false
            caretAfter(view, nodePos, node)
            return true
          },
          handleTextInput: (view, _from, _to, text) => {
            const selected = selectedAttachment(view.state)
            if (selected === null) return false
            caretAfter(view, selected.from, selected.node)
            view.dispatch(view.state.tr.insertText(text))
            return true
          },
          handlePaste: (view) => {
            const selected = selectedAttachment(view.state)
            // The paste itself goes on as usual, at the caret after the attachment.
            if (selected !== null) caretAfter(view, selected.from, selected.node)
            return false
          },
        },
      }),
    ]
  },
})
