import type { Editor } from "@tiptap/core"

/**
 * Puts focus in the editor's text. A read-only editor (reading view, or locked) cannot take a
 * caret, so it takes focus as a whole: keys then still reach the note and its shortcuts.
 */
export const focusEditor = (editor: Editor): void => {
  if (editor.isEditable) {
    editor.commands.focus()
    return
  }
  const dom = editor.view.dom as HTMLElement
  if (!dom.hasAttribute("tabindex")) dom.tabIndex = -1
  dom.focus({ preventScroll: true })
}
