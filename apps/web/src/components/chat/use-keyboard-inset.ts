import { useEffect, useState, type RefObject } from "react"

/**
 * How far the on-screen keyboard reaches over the bottom of `ref`'s element, in px. Phones keep
 * the layout viewport when the keyboard opens and only shrink the visual viewport, so a composer
 * at the bottom of the page would sit under the keyboard; padding the pane by this amount keeps
 * it (and the last message above it) visible. Zero without a keyboard or `visualViewport`.
 */
export function useKeyboardInset(ref: RefObject<HTMLElement | null>): number {
  const [inset, setInset] = useState(0)
  useEffect(() => {
    const viewport = window.visualViewport
    const element = ref.current
    if (viewport === null || element === null) return
    let frame = 0
    const measure = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        // The caller pads the element itself, which moves its content but not its bottom edge.
        const bottom = element.getBoundingClientRect().bottom
        const next = Math.max(0, Math.round(bottom - (viewport.offsetTop + viewport.height)))
        setInset((current) => (Math.abs(current - next) < 2 ? current : next))
      })
    }
    measure()
    viewport.addEventListener("resize", measure)
    viewport.addEventListener("scroll", measure)
    return () => {
      cancelAnimationFrame(frame)
      viewport.removeEventListener("resize", measure)
      viewport.removeEventListener("scroll", measure)
    }
  }, [ref])
  return inset
}
