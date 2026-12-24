import { useCallback, useState } from "react"

/** Which ends of a horizontal scroller hide content. */
interface ScrollEdges {
  readonly start: boolean
  readonly end: boolean
}

const NONE: ScrollEdges = { start: false, end: false }

/** The mask for each case: a soft edge only where there is more to scroll to. */
const MASK = {
  none: "",
  start: "[mask-image:linear-gradient(to_right,transparent,black_2.5rem)]",
  end: "[mask-image:linear-gradient(to_left,transparent,black_2.5rem)]",
  both: "[mask-image:linear-gradient(to_right,transparent,black_2.5rem,black_calc(100%-2.5rem),transparent)]",
} as const

/**
 * Fades the ends of a horizontal scroller (tabs, board columns) where content is cut off, and only
 * while it is: a row that fits shows no fade. Returns the ref for the scrolling element and the class to add to
 * it. Remeasures on scroll, resize and when children are added or removed.
 */
export const useScrollFade = () => {
  const [edges, setEdges] = useState<ScrollEdges>(NONE)
  const ref = useCallback((element: HTMLElement | null) => {
    if (element === null) return
    const measure = () => {
      const start = element.scrollLeft > 4
      const end = element.scrollLeft + element.clientWidth < element.scrollWidth - 4
      setEdges((current) =>
        current.start === start && current.end === end ? current : { start, end },
      )
    }
    measure()
    element.addEventListener("scroll", measure, { passive: true })
    const resizes = new ResizeObserver(measure)
    resizes.observe(element)
    const children = new MutationObserver(measure)
    children.observe(element, { childList: true })
    return () => {
      element.removeEventListener("scroll", measure)
      resizes.disconnect()
      children.disconnect()
    }
  }, [])
  const mask = edges.start ? (edges.end ? "both" : "start") : edges.end ? "end" : "none"
  return [ref, MASK[mask]] as const
}
