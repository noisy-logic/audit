/**
 * Kobalte keeps an overlay that is animating out mounted, and on top of its stack of layers: an
 * Escape pressed meanwhile (a pick, then Escape at once) goes to that closed overlay and closes
 * nothing. Spread on an overlay's content (or pass its two parts), this hands such an Escape on to
 * the overlay below once the closed one has left.
 *
 * `close` is for a content whose own Escape handler this one replaces (Kobalte's select content
 * spreads it over its own): what that one did while the overlay is open.
 */
export const passEscapeWhenClosed = (close?: () => void) => {
  let content: HTMLElement | undefined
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
