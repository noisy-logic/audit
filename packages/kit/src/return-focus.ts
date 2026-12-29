import { createRenderEffect, on } from "solid-js"

/** How long focus is offered again once an overlay is gone, while the page is still inert. */
const FRAMES_AFTER = 60

const FOCUSABLE =
  "a[href], button:not(:disabled), input:not(:disabled):not([type=hidden]), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex='-1'])"

/**
 * What a menu with no trigger of its own (a context menu) stands for, set as it opens: an overlay
 * opened from one of its items gives focus back there, the item being gone with the menu.
 */
export const menuOpeners = new WeakMap<Element, HTMLElement>()

/**
 * The control a right click or long press on `target` stands for: the control itself, else the
 * first control of the nearest element around it that holds one, inside `area` (a card's).
 */
export const controlAt = (target: Element, area: Element): HTMLElement | null => {
  for (let at: Element | null = target; at !== null && at !== area; at = at.parentElement) {
    if (at.matches(FOCUSABLE)) return at as HTMLElement
    const inside = at.querySelector<HTMLElement>(FOCUSABLE)
    if (inside !== null) return inside
  }
  return null
}

/** Where an opener sits in a list: its item's position, and which of the item's controls it is. */
export type Place = { list: Element; section: Element | null; index: number; control: number }

export const placeOf = (element: HTMLElement): Place | null => {
  const item = element.closest("li, tr, [role=row], [role=listitem]")
  const list = item?.parentElement
  if (item === null || item === undefined || list === null || list === undefined) return null
  return {
    list,
    section: list.closest("section"),
    index: [...list.children].indexOf(item),
    control: [...item.querySelectorAll<HTMLElement>(FOCUSABLE)].indexOf(element),
  }
}

/**
 * The opener's item is gone (it was removed): the same control of the item now in its place, or of
 * the last one, else the heading of the section around the list.
 */
export const inPlace = (place: Place): HTMLElement | null => {
  const items = place.list.isConnected ? [...place.list.children] : []
  const item = items[Math.min(place.index, items.length - 1)]
  const controls = item === undefined ? [] : [...item.querySelectorAll<HTMLElement>(FOCUSABLE)]
  const control = controls[place.control] ?? controls[0]
  if (control !== undefined) return control
  const heading =
    place.section?.isConnected === true
      ? place.section.querySelector<HTMLElement>("h1, h2, h3, h4")
      : null
  if (heading !== null && !heading.hasAttribute("tabindex")) heading.tabIndex = -1
  return heading
}

/**
 * Overlays opened by their `open` prop (not by a Kobalte trigger) give focus back to the element
 * that had it when they opened; when that is gone, to the item now in its place in the list, else
 * the list's section heading. Pass the result as the content's `onCloseAutoFocus`. While `wanted`
 * is false as it closes, the page gives the focus itself.
 */
export const createReturnFocus = (open: () => boolean, wanted: () => boolean = () => true) => {
  let opener: HTMLElement | null = null
  let place: Place | null = null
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
          (menu === null || menu === undefined ? undefined : menuOpeners.get(menu)) ??
          document.activeElement
        place = placeOf(opener)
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
    if (!wanted() || focusMovedOn(event)) {
      opener = null
      place = null
      event.preventDefault()
      return
    }
    const element = opener
    const where = place
    opener = null
    place = null
    // Redrawn while the overlay was open or on its way out (a list that renders its rows again):
    // its successor, known by the same id, takes focus; else what is now in its place.
    const target = () => {
      if (element === null || element.isConnected) return element
      const successor = element.id === "" ? null : document.getElementById(element.id)
      return successor ?? (where === null ? null : inPlace(where))
    }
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
