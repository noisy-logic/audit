import { createEffect, createRenderEffect, on } from "solid-js"

/** How long focus is offered again once an overlay is gone, while the page is still inert. */
const FRAMES_AFTER = 60

/** Whether the last press was a pointer's (a click, a tap), not a key's: a person's, not a script's. */
let pointed = false
if (typeof window !== "undefined") {
  window.addEventListener("pointerdown", (event) => (pointed ||= event.isTrusted), {
    capture: true,
  })
  window.addEventListener("keydown", (event) => (pointed &&= !event.isTrusted), { capture: true })
}

/**
 * Gives `element` the focus an overlay hands back, without scrolling. After a pointer's press it
 * shows no ring: the browser would carry over the ring of the field that had the focus inside the
 * overlay, and the control would look keyboard-focused to someone who used only the mouse. After a
 * key the browser decides, and the ring shows.
 */
export const giveFocus = (element: HTMLElement) =>
  element.focus(pointed ? { preventScroll: true, focusVisible: false } : { preventScroll: true })

/**
 * An overlay's trigger, for Kobalte's own giving back of the focus as the overlay closes: a press
 * outside it leaves the focus where it went, anything else (the trigger again, a choice) gives it
 * to the trigger, which `giveFocus` does first, so Kobalte's own call finds it there and the ring
 * is the one `giveFocus` chose. Pass `ref` to the trigger, the rest to the content.
 */
export const createTriggerFocus = () => {
  let trigger: HTMLElement | undefined
  let outside = false
  return {
    ref: (element: HTMLElement) => {
      trigger = element
    },
    onInteractOutside: (event: Event) => {
      if (!(event.target instanceof Node && trigger?.contains(event.target) === true))
        outside = true
    },
    onCloseAutoFocus: (event: Event) => {
      const back = !outside && !focusMovedOn(event)
      outside = false
      if (back && trigger?.isConnected === true) giveFocus(trigger)
    },
  }
}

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
 * the list's section heading. Pass the result as the content's `onCloseAutoFocus`.
 */
export const createReturnFocus = (
  open: () => boolean,
  options: {
    /**
     * The overlay, when the page under it can be used while it slides out: focus goes back as it
     * closes. Kobalte says so only once the content is gone, and keys pressed until then are lost.
     */
    readonly overlay?: () => HTMLElement | undefined
    /**
     * What takes the focus in the opener's place, asked once it closes: what the overlay went on to
     * show. `undefined` leaves it to the opener; `null` says it is not drawn yet, or that the page
     * gives the focus itself.
     */
    readonly instead?: () => HTMLElement | null | undefined
  } = {},
) => {
  const instead = () => options.instead?.()
  let opener: HTMLElement | null = null
  let place: Place | null = null
  // A render effect: it runs as `open` turns true, before the overlay mounts and moves focus.
  createRenderEffect(
    on(open, (isOpen, wasOpen) => {
      if (
        isOpen &&
        document.activeElement instanceof HTMLElement &&
        document.activeElement !== document.body &&
        // It shows something else now, asked for from inside it: the opener is still the page's.
        !(wasOpen === true && document.activeElement.closest("[role=dialog]") !== null)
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
  /** Gives the focus back from `overlay`; `false` when there is nothing to give it to. */
  const give = (overlay: Node | null): boolean => {
    if (movedOnFrom(overlay)) {
      opener = null
      place = null
      return true
    }
    const element = opener
    const where = place
    opener = null
    place = null
    // Redrawn while the overlay was open or on its way out (a list that renders its rows again):
    // its successor, known by the same id, takes focus; else what is now in its place.
    const target = () => {
      const other = instead()
      if (other !== undefined) return other
      if (element === null || element.isConnected) return element
      const successor = element.id === "" ? null : document.getElementById(element.id)
      return successor ?? (where === null ? null : inPlace(where))
    }
    let waiting = instead() === null
    if (!waiting && target()?.isConnected !== true) return false
    const first = target()
    if (first !== null) giveFocus(first)
    // While the overlay animates out, its focus trap and the inert page behind it can undo this:
    // once it is gone, focus is given again, unless it already holds or has moved on.
    let left = FRAMES_AFTER
    const settle = () => {
      if (open()) return
      if (waiting && target() !== null) {
        waiting = false
        const now = target()
        if (now !== null && !movedOnFrom(overlay)) giveFocus(now)
      }
      if (overlay?.isConnected !== true) {
        const active = document.activeElement
        if (active !== null && active !== document.body) return
        const now = target()
        if (now !== null) giveFocus(now)
        // The page may stay inert for a moment longer than the overlay.
        if (document.activeElement !== document.body || --left === 0) return
      }
      requestAnimationFrame(settle)
    }
    requestAnimationFrame(settle)
    return true
  }
  if (options.overlay !== undefined)
    createEffect(
      on(open, (isOpen, wasOpen) => {
        if (!isOpen && wasOpen === true) give(options.overlay?.() ?? null)
      }),
    )
  return (event: Event) => {
    // Kobalte also says so while it sets its focus trap up again under an open overlay. Nothing
    // closed: focus stays, and the opener is kept for when it does.
    if (open() || give(event.currentTarget instanceof Node ? event.currentTarget : null))
      event.preventDefault()
  }
}

/** Whether the focus is on something outside `overlay`. */
const movedOnFrom = (overlay: Node | null): boolean => {
  const active = document.activeElement
  return active !== null && active !== document.body && overlay?.contains(active) !== true
}

/**
 * Whether focus already went on from the overlay closing (`event` is its close auto-focus,
 * dispatched on the overlay): to the page, or to what one of its items opened. Then the overlay
 * leaves it there instead of taking it back to its opener.
 */
export const focusMovedOn = (event: Event): boolean => {
  const overlay = event.currentTarget instanceof Node ? event.currentTarget : event.target
  return movedOnFrom(overlay instanceof Node ? overlay : null)
}
