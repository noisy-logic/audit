import { onCleanup } from "solid-js"

/**
 * Kobalte keeps an overlay that is animating out mounted, and on top of its stack of layers: an
 * Escape pressed meanwhile (a pick, then Escape at once) goes to that closed overlay and closes
 * nothing. Spread on an overlay's content (or pass its two parts), this hands such an Escape on to
 * the overlay below once the closed one has left.
 *
 * Only an overlay that was closed before the key: a combobox's input closes its list on the same
 * Escape, before the layers hear it, and that Escape is spent. Handed on, it closed the dialog the
 * combobox is in. Called in a component: it listens while that component lives.
 *
 * `close` is for a content whose own Escape handler this one replaces (Kobalte's select content
 * spreads it over its own): what that one did while the overlay is open.
 */
export const passEscapeWhenClosed = (close?: () => void) => {
  let content: HTMLElement | undefined
  /** Whether the overlay was already closed as the last Escape went down, before anyone heard it. */
  let closedBefore = false
  const note = (event: KeyboardEvent) => {
    if (event.key === "Escape") closedBefore = content?.hasAttribute("data-closed") === true
  }
  if (typeof window !== "undefined") {
    window.addEventListener("keydown", note, { capture: true })
    onCleanup(() => window.removeEventListener("keydown", note, { capture: true }))
  }
  return {
    ref: (element: HTMLElement) => {
      content = element
    },
    onEscapeKeyDown: (event: KeyboardEvent) => {
      const element = content
      if (element === undefined || !element.hasAttribute("data-closed")) {
        close?.()
        return
      }
      event.preventDefault()
      // Closed by this very Escape (its list, from its input): nothing more to close.
      if (!closedBefore) return
      const from = document.activeElement
      const resend = () => {
        if (element.isConnected) {
          requestAnimationFrame(resend)
          return
        }
        const target = from?.isConnected ? from : document.body
        target.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true }),
        )
      }
      requestAnimationFrame(resend)
    },
  }
}
