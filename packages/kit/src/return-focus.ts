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
    if (focusMovedOn(event)) {
      opener = null
      event.preventDefault()
      return
    }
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
    // A focus trap still up while the overlay animates out (a dialog closed by its own submit)
    // can take focus back to a field that leaves with it; once that field is gone, focus is given
    // again. Watched for as long as an overlay takes to go.
    const overlay = event.currentTarget instanceof Node ? event.currentTarget : null
    const until = performance.now() + 1000
    const settle = () => {
      const active = document.activeElement
      if (!target.isConnected || active === target) return
      // The page outside a modal stays inert until it has gone: a focus given too soon is lost.
      if (active === null || active === document.body || overlay?.contains(active) === true)
        target.focus({ preventScroll: true })
      if (document.activeElement !== target && performance.now() < until)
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
