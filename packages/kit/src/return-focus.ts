import { createEffect, on } from "solid-js"

/**
 * Overlays opened by their `open` prop (not by a Kobalte trigger) give focus back to the element
 * that had it when they opened. Pass the result as the content's `onCloseAutoFocus`.
 */
export const createReturnFocus = (open: () => boolean) => {
  let opener: HTMLElement | null = null
  createEffect(
    on(open, (isOpen) => {
      if (
        isOpen &&
        document.activeElement instanceof HTMLElement &&
        document.activeElement !== document.body
      ) {
        opener = document.activeElement
      }
    }),
  )
  return (event: Event) => {
    if (opener === null || !opener.isConnected) return
    event.preventDefault()
    opener.focus()
    opener = null
  }
}
