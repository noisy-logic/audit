import type { Editor, FocusPosition } from "@tiptap/core"

/**
 * Moves the caret and the keyboard to the editor at once. TipTap's own `focus` waits for the next
 * frame, so letters typed right after the key that led here would still go where the focus was.
 */
export const focusNow = (editor: Editor, position: FocusPosition): void => {
  editor.view.focus()
  editor.commands.focus(position)
}

/**
 * Puts focus in the editor's text. A read-only editor (reading view, or locked) cannot take a
 * caret, so it takes focus as a whole: keys then still reach the note and its shortcuts.
 */
export const focusEditor = (editor: Editor): void => {
  if (editor.isEditable) {
    focusNow(editor, null)
    return
  }
  const dom = editor.view.dom as HTMLElement
  if (!dom.hasAttribute("tabindex")) dom.tabIndex = -1
  dom.focus({ preventScroll: true })
}

/**
 * Puts the caret at the end of the note for typing on, as a click below the text does in
 * Obsidian. A note ending in a block that holds no text (an embed, an image, a table) gets an
 * empty paragraph first: left at the end, the caret would select that block and the next key
 * would replace it. The footnote section stays last, so a note ending in it is entered as is.
 */
export const focusEnd = (editor: Editor): void => {
  const last = editor.state.doc.lastChild
  if (last !== null && !last.isTextblock && last.type.name !== "footnotes")
    editor.commands.insertContentAt(editor.state.doc.content.size, { type: "paragraph" })
  focusNow(editor, "end")
}
