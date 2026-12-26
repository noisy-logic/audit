import { createRenderEffect, on } from "solid-js"

/**
 * Overlays opened by their `open` prop (not by a Kobalte trigger) give focus back to the element
 * that had it when they opened. Pass the result as the content's `onCloseAutoFocus`.
 */
export const createReturnFocus = (open: () => boolean) => {
  let opener: HTMLElement | null = null
  // A render effect: it runs as `open` turns true, before the overlay mounts and moves focus.
  createRenderEffect(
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
    // Redrawn while the overlay was open (a list that renders its rows again): its successor,
    // known by the same id, takes focus.
    const target =
      opener === null || opener.isConnected || opener.id === ""
        ? opener
        : document.getElementById(opener.id)
    opener = null
    if (target === null || !target.isConnected) return
    event.preventDefault()
    target.focus({ preventScroll: true })
  }
}
