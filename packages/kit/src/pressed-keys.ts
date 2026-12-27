/** The keys that act on what has focus (submit, press, type a space). */
const acting = (key: string) => key === "Enter" || key === " "

/**
 * Keeps an overlay from acting on Enter or Space pressed outside it. A menu item or button that
 * opens the overlay acts on the key going down; the overlay takes focus at once, so the rest of
 * that same press (its `keypress`, a held key's repeats, its `keyup`) would land in the overlay's
 * first field or button: a form submitted empty, a confirmation cancelled, a space typed over a
 * selected name. Only a key that went down inside the overlay acts there. Call with the overlay's
 * content element, once it is in the document; the listeners go with the element.
 */
export const keepKeysPressedOutside = (element: HTMLElement) => {
  const pressedHere = new Set<string>()
  const swallow = (event: KeyboardEvent) => {
    event.preventDefault()
    event.stopPropagation()
  }
  element.addEventListener(
    "keydown",
    (event) => {
      if (!acting(event.key)) return
      if (!event.repeat) pressedHere.add(event.key)
      else if (!pressedHere.has(event.key)) swallow(event)
    },
    true,
  )
  element.addEventListener(
    "keypress",
    (event) => {
      if (acting(event.key) && !pressedHere.has(event.key)) swallow(event)
    },
    true,
  )
  element.addEventListener(
    "keyup",
    (event) => {
      if (!acting(event.key)) return
      if (!pressedHere.delete(event.key)) swallow(event)
    },
    true,
  )
}

/**
 * For a menu item's `onKeyDown`: the item acts on Enter or Space going down, and nothing else
 * should (the browser's `keypress` reaching what the item opened).
 */
export const claimActingKey = (event: KeyboardEvent) => {
  if (acting(event.key)) event.preventDefault()
}
