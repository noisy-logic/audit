import { createRenderEffect, on } from "solid-js"

/** How long focus is offered again once an overlay is gone, while the page is still inert. */
const FRAMES_AFTER = 60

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
        // Opened from a menu's item: the item goes with the menu, so focus goes back to the
        // button that opened the menu (its content is labelled by it).
        const menu = document.activeElement.closest("[role=menu]")
        const trigger = menu?.getAttribute("aria-labelledby")
        opener =
          (trigger === null || trigger === undefined ? null : document.getElementById(trigger)) ??
          document.activeElement
      }
    }),
  )
  return (event: Event) => {
    // Kobalte also says so while it sets its focus trap up again under an open overlay. Nothing
    // closed: focus stays, and the opener is kept for when it does.
    if (open()) {
      event.preventDefault()
      return
    }
    if (focusMovedOn(event)) {
      opener = null
      event.preventDefault()
      return
    }
    const element = opener
    opener = null
    // Redrawn while the overlay was open or on its way out (a list that renders its rows again):
    // its successor, known by the same id, takes focus.
    const target = () =>
      element === null || element.isConnected || element.id === ""
        ? element
        : document.getElementById(element.id)
    if (target()?.isConnected !== true) return
    event.preventDefault()
    target()?.focus({ preventScroll: true })
    // While the overlay animates out, its focus trap and the inert page behind it can undo this:
    // once it is gone, focus is given again, unless it already holds or has moved on.
    const overlay = event.currentTarget instanceof Node ? event.currentTarget : null
    let left = FRAMES_AFTER
    const settle = () => {
      if (open()) return
      if (overlay?.isConnected !== true) {
        const active = document.activeElement
        if (active !== null && active !== document.body) return
        target()?.focus({ preventScroll: true })
        // The page may stay inert for a moment longer than the overlay.
        if (document.activeElement !== document.body || --left === 0) return
      }
      requestAnimationFrame(settle)
    }
    requestAnimationFrame(settle)
  }
}

/**
 * Whether focus already went on from the overlay closing (`event` is its close auto-focus,
 * dispatched on the overlay): to the page, or to what one of its items opened. Then the overlay
 * leaves it there instead of taking it back to its opener.
 */
export const focusMovedOn = (event: Event): boolean => {
  const active = document.activeElement
  const overlay = event.currentTarget instanceof Node ? event.currentTarget : event.target
  return (
    active !== null &&
    active !== document.body &&
    !(overlay instanceof Node && overlay.contains(active))
  )
}
