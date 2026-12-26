const GAP = 6
const MARGIN = 8

export interface PopupPlacement {
  readonly top: number
  readonly left: number
  /** Limits the popup height to the space on the chosen side of the anchor. */
  readonly maxHeight: number
}

/**
 * Places a popup under the anchor, flipping above it when the bottom edge would leave the viewport
 * and the space above is larger, and shifting it left so the right edge stays visible.
 */
export const placePopup = (
  anchor: { readonly top: number; readonly bottom: number; readonly left: number },
  popup: { readonly width: number; readonly height: number },
  viewport: { readonly width: number; readonly height: number },
): PopupPlacement => {
  const below = viewport.height - anchor.bottom - GAP - MARGIN
  const above = anchor.top - GAP - MARGIN
  const flip = popup.height > below && above > below
  const top = flip
    ? Math.max(MARGIN, anchor.top - GAP - Math.min(popup.height, above))
    : anchor.bottom + GAP
  const maxHeight = Math.max(0, flip ? above : below)
  const left = Math.max(MARGIN, Math.min(anchor.left, viewport.width - popup.width - MARGIN))
  return { top, left, maxHeight }
}

/**
 * Places a rendered caret popup on screen below or above `anchor`, and caps its height to fit;
 * measure again after each change of the anchor or of the row count, which sets its height.
 */
export const measurePopup = (anchor: DOMRect, element: HTMLElement): PopupPlacement => {
  // Measure the popup at its full height: held to the last placement's limit (a first render
  // with no rows yet), it would keep fitting under the caret and never flip above it.
  element.style.maxHeight = ""
  const next = placePopup(
    anchor,
    { width: element.offsetWidth, height: element.offsetHeight },
    // The visual viewport leaves out an on-screen keyboard.
    {
      width: window.innerWidth,
      height: Math.min(window.innerHeight, window.visualViewport?.height ?? Infinity),
    },
  )
  element.style.maxHeight = `${next.maxHeight}px`
  return next
}
