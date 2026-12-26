/**
 * Swipe to dismiss for sheets and drawers: the surface follows the finger 1:1 and is dismissed on
 * a fling (velocity above 0.11 px/ms) or past a third of its size; otherwise it springs back.
 * Pointer capture keeps the drag alive outside the handle; a second finger is ignored.
 */
export const createSheetDrag = (axis: "y" | "x-left" | "x-right", onDismiss: () => void) => {
  let surface: HTMLElement | undefined
  let start = 0
  let startTime = 0
  let pointer: number | null = null
  let distance = 0

  const offset = (event: PointerEvent) => {
    const moved =
      axis === "y"
        ? event.clientY - start
        : axis === "x-right"
          ? event.clientX - start
          : start - event.clientX
    // Past the open position the surface moves less the further it is pulled.
    return moved < 0 ? -Math.sqrt(-moved) * 2 : moved
  }

  // Springs the surface back to its place, then hands its transitions back to the stylesheet, so
  // a later close still slides it out.
  const springBack = () => {
    if (surface === undefined) return
    const element = surface
    if (distance === 0) {
      element.style.transition = ""
      return
    }
    element.style.transition = "transform 200ms var(--ease-out)"
    element.addEventListener("transitionend", () => (element.style.transition = ""), {
      once: true,
    })
    place(0)
  }

  const place = (value: number) => {
    if (surface === undefined) return
    surface.style.transform =
      value === 0
        ? ""
        : axis === "y"
          ? `translateY(${value}px)`
          : `translateX(${axis === "x-right" ? value : -value}px)`
  }

  return {
    /** Marks the element that moves. */
    surface: (element: HTMLElement) => {
      surface = element
    },
    onPointerDown: (event: PointerEvent) => {
      if (pointer !== null || event.button !== 0) return
      pointer = event.pointerId
      start = axis === "y" ? event.clientY : event.clientX
      startTime = event.timeStamp
      distance = 0
      if (surface !== undefined) surface.style.transition = "none"
    },
    onPointerMove: (event: PointerEvent) => {
      if (event.pointerId !== pointer) return
      distance = offset(event)
      // Captured only once it moves: capturing on press would send a tap's click to the surface
      // instead of the link or button under it.
      const element = event.currentTarget as HTMLElement
      if (Math.abs(distance) > 4 && !element.hasPointerCapture(event.pointerId))
        element.setPointerCapture(event.pointerId)
      place(distance)
    },
    onPointerUp: (event: PointerEvent) => {
      if (event.pointerId !== pointer || surface === undefined) return
      pointer = null
      const size = axis === "y" ? surface.offsetHeight : surface.offsetWidth
      const velocity = distance / Math.max(1, event.timeStamp - startTime)
      if (distance > size / 3 || velocity > 0.11) {
        // The exit transition takes over from where the finger left the surface.
        surface.style.transition = ""
        onDismiss()
      } else springBack()
    },
    onPointerCancel: () => {
      pointer = null
      springBack()
    },
  }
}
