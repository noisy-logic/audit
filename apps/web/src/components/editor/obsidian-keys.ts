import { Extension, type Editor } from "@tiptap/core"
import type { ResolvedPos } from "@tiptap/pm/model"
import { Plugin, PluginKey, TextSelection } from "@tiptap/pm/state"

/** The depth of the block a line move acts on: the list item holding the caret, else the top block. */
const movableDepth = ($pos: ResolvedPos): number => {
  for (let depth = $pos.depth; depth > 0; depth--) {
    const name = $pos.node(depth).type.name
    if (name === "listItem" || name === "taskItem") return depth
  }
  return Math.min(1, $pos.depth)
}

/**
 * Moves the block holding the caret (a list item with what is nested under it, or a top-level
 * block) one place up or down among its siblings, keeping the caret in it. As Obsidian's
 * Alt+↑/↓ ("Move line up/down").
 */
export const moveBlock = (editor: Editor, step: -1 | 1): boolean =>
  editor.commands.command(({ tr, dispatch }) => {
    const { $from } = tr.selection
    const depth = movableDepth($from)
    if (depth < 1) return false
    const parent = $from.node(depth - 1)
    const index = $from.index(depth - 1)
    const target = index + step
    if (target < 0 || target >= parent.childCount) return false
    const start = $from.before(depth)
    const end = $from.after(depth)
    if (dispatch === undefined) return true
    // The neighbour moves across, so the caret (and a collaborator's) stays where it is in the text.
    const sibling = parent.child(target)
    if (step === -1) {
      tr.insert(end, sibling)
      tr.delete(start - sibling.nodeSize, start)
    } else {
      tr.delete(end, end + sibling.nodeSize)
      tr.insert(start, sibling)
    }
    tr.scrollIntoView()
    return true
  })

/** Toggles the checkbox of the task item holding the caret, or turns the line into a task. */
export const toggleCheckbox = (editor: Editor): boolean => {
  const { $from } = editor.state.selection
  for (let depth = $from.depth; depth > 0; depth--) {
    const node = $from.node(depth)
    if (node.type.name !== "taskItem") continue
    const pos = $from.before(depth)
    return editor.commands.command(({ tr }) => {
      tr.setNodeMarkup(pos, undefined, { ...node.attrs, checked: node.attrs.checked !== true })
      return true
    })
  }
  return editor.commands.toggleTaskList()
}

/** Typed with a selection, these wrap it in their mark instead of replacing it. */
const MARK_KEYS: Readonly<Record<string, string>> = {
  "*": "italic",
  _: "italic",
  "=": "highlight",
  "~": "strike",
  "`": "code",
}

/** Typed with a selection, these wrap it in the pair instead of replacing it. */
const PAIRS: Readonly<Record<string, string>> = {
  "(": ")",
  "[": "]",
  "{": "}",
  '"': '"',
}

/**
 * Obsidian's editing keys that the editor does not have yet: Alt+↑/↓ move the line or list item,
 * Ctrl/⌘+L toggles a checkbox, Ctrl/⌘+] and Ctrl/⌘+[ indent and unindent list items, and typing a
 * Markdown mark or an opening bracket over a selection wraps it instead of replacing it.
 * Tab and Shift+Tab already indent list items, and Enter continues a list.
 */
export const ObsidianKeys = Extension.create({
  name: "obsidianKeys",

  addKeyboardShortcuts() {
    return {
      "Alt-ArrowUp": ({ editor }) => editor.isEditable && moveBlock(editor, -1),
      "Alt-ArrowDown": ({ editor }) => editor.isEditable && moveBlock(editor, 1),
      "Mod-l": ({ editor }) => editor.isEditable && toggleCheckbox(editor),
      "Mod-]": ({ editor }) =>
        editor.commands.sinkListItem("listItem") || editor.commands.sinkListItem("taskItem"),
      "Mod-[": ({ editor }) =>
        editor.commands.liftListItem("listItem") || editor.commands.liftListItem("taskItem"),
    }
  },

  addProseMirrorPlugins() {
    const editor = this.editor
    return [
      new Plugin({
        key: new PluginKey("obsidianWrap"),
        props: {
          handleTextInput: (view, from, to, text) => {
            if (from === to || view.composing || !editor.isEditable) return false
            const mark = MARK_KEYS[text]
            if (mark !== undefined && view.state.schema.marks[mark] !== undefined) {
              return editor.chain().setTextSelection({ from, to }).toggleMark(mark).run()
            }
            const close = PAIRS[text]
            if (close === undefined) return false
            const tr = view.state.tr.insertText(close, to).insertText(text, from)
            tr.setSelection(TextSelection.create(tr.doc, from + 1, to + 1))
            view.dispatch(tr)
            return true
          },
        },
      }),
    ]
  },
})
