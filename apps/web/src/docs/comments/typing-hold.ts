/**
 * Keeps what is typed for a field that is still on its way: its pane opens, its code loads. Until
 * it takes the focus, the keys would go on to where the focus was, and a comment begun on a
 * selection would be typed over the very text it is about. An unseen box takes the focus at once
 * instead (any input method can write in it), and the field takes over what it got.
 */
import type { Editor } from "@tiptap/core"

/** A field that has not come by then does not come: the focus goes back. */
const GIVE_UP_MS = 5000

let held: { readonly box: HTMLTextAreaElement; readonly from: Element | null } | undefined
let givingUp = 0

const end = () => {
  const box = held?.box
  held = undefined
  window.clearTimeout(givingUp)
  box?.remove()
}

/** The field does not come: the focus goes back to where it was. */
export const releaseTyping = (): void => {
  const from = held?.from
  const waiting = held !== undefined && document.activeElement === held.box
  end()
  if (waiting && from instanceof HTMLElement) from.focus({ preventScroll: true })
}

/** Takes the focus for the field `label` names, until `handTyping` or `releaseTyping`. */
export const holdTyping = (label: string): void => {
  end()
  const box = document.createElement("textarea")
  box.setAttribute("aria-label", label)
  box.className = "sr-only"
  held = { box, from: document.activeElement }
  // Enter would send in the field: there is nothing to send yet, and no line to break.
  box.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.isComposing) event.preventDefault()
  })
  // The person went elsewhere. The field takes the focus the same way: it has its turn first.
  box.addEventListener("blur", () =>
    window.setTimeout(() => {
      if (held?.box === box) end()
    }),
  )
  document.body.append(box)
  box.focus({ preventScroll: true })
  givingUp = window.setTimeout(releaseTyping, GIVE_UP_MS)
}

/** Hands what was typed to `editor`, the field's, which is about to take the focus. */
export const handTyping = (editor: Editor): void => {
  const waiting = held?.box
  if (waiting === undefined) return
  const dom = editor.view.dom
  const hand = () => {
    if (held?.box !== waiting) return
    const text = waiting.value
    end()
    // After the caret was put in place, which follows the focus in the same turn.
    if (text !== "")
      queueMicrotask(() => {
        if (!editor.isDestroyed) editor.view.dispatch(editor.state.tr.insertText(text))
      })
  }
  dom.addEventListener("focus", hand, { once: true })
}
