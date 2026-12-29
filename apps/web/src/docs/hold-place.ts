/**
 * Keeps the reader's place in a doc while its blocks find their real size. A block out of view
 * counts a few lines until it was drawn once (`content-visibility` in `rich-text.css`), so a place
 * scrolled to moves as the blocks around it are drawn, and a text drawn anew (the editor taking
 * over from the saved text) forgets every size that was known.
 */

const SCROLLER = "[data-doc-scroll]"

/** Frames without a move after which the blocks around the place are drawn. */
const QUIET_FRAMES = 4
/** No longer than this, about a second. */
const MAX_FRAMES = 60

/** What the reader does to scroll: from then on the place is theirs. */
const TAKES_OVER = ["wheel", "touchstart", "pointerdown", "keydown"] as const

/** The blocks of a drawn text, the saved one's and the editor's alike. */
export const textBlocks = (root: Element): ReadonlyArray<Element> => {
  const text = root.matches(".rich-text") ? root : (root.querySelector(".rich-text") ?? root)
  return [...text.children].filter((child) => !child.classList.contains("fold-gutter"))
}

/** The place in the text a press at this point means: the block, and where in it. */
export const pointIn = (root: Element, x: number, y: number) => {
  const blocks = textBlocks(root)
  const below = blocks.findIndex((block) => block.getBoundingClientRect().bottom >= y)
  const index = below === -1 ? blocks.length - 1 : below
  const box = blocks[index]?.getBoundingClientRect()
  return box === undefined ? undefined : { block: index, x: x - box.left, y: y - box.top }
}

/** The hold on each scroller, ended when another begins. */
const holds = new WeakMap<Element, () => void>()

/** Keeps `element` `top` px under the top of its doc's scroller, until it stays there by itself. */
export const holdPlace = (element: Element, top: number): void => {
  const scroller = element.closest<HTMLElement>(SCROLLER)
  if (scroller === null) return
  holds.get(scroller)?.()
  // The browser's own anchoring would correct the same moves a second time.
  scroller.style.overflowAnchor = "none"
  let frame = 0
  let frames = 0
  let quiet = 0
  let ours: number | undefined
  let held = true
  const stop = () => {
    held = false
    cancelAnimationFrame(frame)
    sizes.disconnect()
    scroller.style.overflowAnchor = ""
    holds.delete(scroller)
    for (const type of TAKES_OVER) scroller.removeEventListener(type, stop, true)
  }
  const correct = () => {
    // Scrolled by something else since (a heading shown, the caret): that is the place now. Less
    // to scroll is not: the text above got shorter.
    const end = scroller.scrollHeight - scroller.clientHeight
    const moved = ours !== undefined && Math.abs(scroller.scrollTop - ours) > 1
    if (!element.isConnected || (moved && scroller.scrollTop < end - 1)) return stop()
    const off = element.getBoundingClientRect().top - scroller.getBoundingClientRect().top - top
    if (Math.abs(off) > 1) {
      scroller.scrollTop += off
      if (scroller.scrollTop !== ours) quiet = 0
    }
    ours = scroller.scrollTop
  }
  // Blocks drawn in a frame change the text's height before that frame is painted: corrected
  // there, the reader never sees the place it would have moved to.
  const sizes = new ResizeObserver(correct)
  const hold = () => {
    correct()
    if (!held) return
    if (++quiet > QUIET_FRAMES || ++frames > MAX_FRAMES) return stop()
    frame = requestAnimationFrame(hold)
  }
  if (element.parentElement !== null) sizes.observe(element.parentElement)
  holds.set(scroller, stop)
  for (const type of TAKES_OVER)
    scroller.addEventListener(type, stop, { capture: true, passive: true })
  hold()
}

/**
 * Notes which block of `before` the reader has at the top of the view; the returned function keeps
 * the same block there in the text drawn in its place. Nothing to keep at the top of the doc.
 */
export const keepPlaceIn = (before: Element): ((after: Element) => void) => {
  const scroller = before.closest<HTMLElement>(SCROLLER)
  if (scroller === null || scroller.scrollTop <= 0) return () => {}
  const edge = scroller.getBoundingClientRect().top
  const blocks = textBlocks(before)
  const index = blocks.findIndex((block) => block.getBoundingClientRect().bottom > edge)
  const shown = blocks[index]
  if (shown === undefined) return () => {}
  const top = shown.getBoundingClientRect().top - edge
  return (after) => {
    const same = textBlocks(after)[index]
    if (same !== undefined) holdPlace(same, top)
  }
}
