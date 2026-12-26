/**
 * A list of fixed-height rows that renders only those in view. When rows arrive above the ones
 * being looked at (new mail), the scroll position moves with them, so nothing under the reader's
 * eyes or focus shifts; the caller shows how many arrived above.
 */
import {
  type ReactNode,
  type Ref,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from "react"

const OVERSCAN = 6

export interface VirtualListHandle {
  /** Scrolls the row at `index` into view. */
  readonly reveal: (index: number) => void
  readonly scrollToTop: () => void
}

export interface VirtualListProps<T> {
  readonly items: ReadonlyArray<T>
  readonly keyOf: (item: T) => string
  readonly rowHeight: number
  readonly label: string
  readonly renderRow: (item: T, index: number) => ReactNode
  /** Called when the last rows come into view. */
  readonly onEnd?: () => void
  /** Rows that arrived above the first one in view since the reader scrolled down. */
  readonly onArrivedAbove?: (count: number) => void
  readonly footer?: ReactNode
  readonly ref?: Ref<VirtualListHandle>
}

export function VirtualList<T>({
  items,
  keyOf,
  rowHeight,
  label,
  renderRow,
  onEnd,
  onArrivedAbove,
  footer,
  ref,
}: VirtualListProps<T>) {
  const scroller = useRef<HTMLDivElement>(null)
  const [scrollTop, setScrollTop] = useState(0)
  const [height, setHeight] = useState(800)
  // The first row in view and how far it is scrolled, as of the last render.
  const anchor = useRef<{ key: string; offset: number } | null>(null)
  const keys = items.map(keyOf)

  useImperativeHandle(
    ref,
    () => ({
      reveal: (index) => {
        const element = scroller.current
        if (element === null) return
        const top = index * rowHeight
        if (top < element.scrollTop) element.scrollTop = top
        else if (top + rowHeight > element.scrollTop + element.clientHeight)
          element.scrollTop = top + rowHeight - element.clientHeight
      },
      scrollToTop: () => {
        if (scroller.current !== null) scroller.current.scrollTop = 0
      },
    }),
    [rowHeight],
  )

  useLayoutEffect(() => {
    const element = scroller.current
    if (element === null) return
    const previous = anchor.current
    if (previous !== null && element.scrollTop > 0) {
      const index = keys.indexOf(previous.key)
      const expected = Math.floor(element.scrollTop / rowHeight)
      if (index > expected) {
        element.scrollTop = index * rowHeight + previous.offset
        onArrivedAbove?.(index - expected)
      }
    }
    const first = Math.floor(element.scrollTop / rowHeight)
    const key = keys[first]
    anchor.current =
      key === undefined ? null : { key, offset: element.scrollTop - first * rowHeight }
  })

  useEffect(() => {
    const element = scroller.current
    if (element === null) return
    const observer = new ResizeObserver(() => setHeight(element.clientHeight))
    observer.observe(element)
    setHeight(element.clientHeight)
    return () => observer.disconnect()
  }, [])

  const onScroll = useCallback(() => {
    const element = scroller.current
    if (element === null) return
    setScrollTop(element.scrollTop)
    const first = Math.floor(element.scrollTop / rowHeight)
    const key = keys[first]
    anchor.current =
      key === undefined ? null : { key, offset: element.scrollTop - first * rowHeight }
  }, [keys, rowHeight])

  const start = Math.max(0, Math.floor(scrollTop / rowHeight) - OVERSCAN)
  const end = Math.min(items.length, Math.ceil((scrollTop + height) / rowHeight) + OVERSCAN)

  useEffect(() => {
    if (end >= items.length - OVERSCAN && items.length > 0) onEnd?.()
  }, [end, items.length, onEnd])

  return (
    <div
      ref={scroller}
      onScroll={onScroll}
      className="x:relative x:min-h-0 x:flex-1 x:overflow-y-auto x:overscroll-contain"
    >
      <ul
        aria-label={label}
        className="x:relative x:m-0 x:list-none x:p-0"
        style={{ height: items.length * rowHeight }}
      >
        {items.slice(start, end).map((item, offset) => {
          const index = start + offset
          return (
            <li
              key={keys[index]}
              aria-setsize={items.length}
              aria-posinset={index + 1}
              className="x:absolute x:inset-x-0"
              style={{ top: index * rowHeight, height: rowHeight }}
            >
              {renderRow(item, index)}
            </li>
          )
        })}
      </ul>
      {footer}
    </div>
  )
}
