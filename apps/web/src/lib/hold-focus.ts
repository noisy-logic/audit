/**
 * Gives the focus to what `find` finds once it is drawn, and again when a redraw or a closing
 * dialog takes it away: after a change the list is read again, a screen is drawn anew, and the
 * focus would fall to the page. It holds for a moment, and lets go as soon as the person goes
 * elsewhere: a key, the pointer, or a screen reader that moves the focus by itself.
 */
export const holdFocus = (
  find: () => HTMLElement | null | undefined,
  /** Runs once, on what took the focus first (to select a field's text). */
  taken?: (element: HTMLElement) => void,
): void => {
  const start = performance.now()
  let taker: HTMLElement | undefined
  let acted = false
  const act = () => {
    acted = true
  }
  const stop = () => {
    for (const type of ACTS) window.removeEventListener(type, act, true)
  }
  const take = () => {
    const elapsed = performance.now() - start
    if (acted || elapsed > HOLD_MS) return stop()
    const holder = document.activeElement
    const fell = holder === null || holder === document.body
    // Moved on by something else than a redraw, or a dialog that gives its focus back on closing.
    if (!fell && taker !== undefined && holder !== taker && elapsed > CLOSING_MS) return stop()
    const element = find()
    if (element && element !== holder && element.getClientRects().length > 0) {
      element.focus()
      if (taker === undefined) taken?.(element)
      taker = element
    }
    requestAnimationFrame(take)
  }
  for (const type of ACTS) window.addEventListener(type, act, true)
  requestAnimationFrame(take)
}

/** Long enough for the list or the screen to be read and drawn again. */
const HOLD_MS = 1_500

/** While a dialog or a menu that just closed may still give its focus back to its opener. */
const CLOSING_MS = 250

const ACTS = ["keydown", "pointerdown"] as const
