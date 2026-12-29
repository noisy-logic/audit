import type { Editor } from "@tiptap/core"

/**
 * Moves the keyboard and the caret to the editor at once (`null` leaves the caret where it was).
 * TipTap's own `focus` waits for the next frame: letters typed until then go where the focus was,
 * and a field opened in between loses it again. Only an editor that is not on the page yet (its
 * place is still loading, for as many frames as that takes) waits for it: nothing off the page can
 * take the keyboard. It no longer does once the focus moved elsewhere meanwhile.
 */
export const focusNow = (editor: Editor, position: "end" | number | null): void => {
  const take = () => {
    editor.view.focus()
    if (position === null) return
    const at = position === "end" ? editor.state.doc.content.size : position
    editor.chain().setTextSelection(at).scrollIntoView().run()
  }
  if (editor.view.dom.isConnected) {
    take()
    return
  }
  const from = document.activeElement
  const attempt = () => {
    if (editor.isDestroyed || document.activeElement !== from) return
    if (editor.view.dom.isConnected) take()
    else requestAnimationFrame(attempt)
  }
  requestAnimationFrame(attempt)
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
