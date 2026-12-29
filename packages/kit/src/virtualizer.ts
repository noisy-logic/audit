import {
  elementScroll,
  type Key,
  observeElementOffset,
  observeElementRect,
  Virtualizer,
  type VirtualizerOptions,
} from "@tanstack/solid-virtual"
import { batch, createComputed, createSignal, onCleanup, onMount } from "solid-js"

export type VirtualRowsOptions<Scroller extends Element> = Omit<
  VirtualizerOptions<Scroller, Element>,
  "observeElementRect" | "observeElementOffset" | "scrollToFn" | "onChange"
> & {
  /**
   * A row that changes height while its top is above the view (an image loads, a message is
   * edited) moves the scroll position by as much, whichever way the list is being scrolled: the
   * first row in view stays where it is read. Without it the virtualizer leaves a row that spans
   * the top edge, or any row while scrolling up, to push what is below it.
   */
  readonly steady?: boolean
}

/**
 * A virtualizer whose rows are read from its own measurements, never from a copy of them.
 *
 * `@tanstack/solid-virtual` keeps the rows in a Solid store and reconciles it on every change.
 * A change made inside a transition (the router applies a new search in one) sets the store's
 * plain objects at once but its signals only for the transition; a measurement that arrives
 * outside it then writes the same numbers again, the store sees them already there and keeps the
 * old ones in its signals, and a row stays where the previous order put it: on top of its
 * neighbour. Here a change only says that something changed (a signal that never compares), and
 * every read goes to the virtualizer itself, so what is drawn is always what it measured.
 *
 * `instance` is the virtualizer (scroll, read its cache); `rows()` and `total()` are the reactive
 * reads; `measure(element, key)` is how a drawn row gives its height.
 */
export const createVirtualRows = <Scroller extends Element>(
  options: VirtualRowsOptions<Scroller>,
) => {
  const [changed, setChanged] = createSignal(undefined, { equals: false })
  // The scroller as the virtualizer may see it: only once it is in the document. Solid builds
  // elements from templates, in a document without a window, and under a Suspense boundary they
  // stay there a while; the virtualizer watches an element's size through its window, so one
  // handed over then is never measured, and the list draws nothing for good.
  const [attached, setAttached] = createSignal<Scroller | null>(null)
  // A list may keep its scroller in a plain variable, set by its ref after this first runs and
  // followed by no signal: looked at again once mounted, and with every new count.
  const [mounted, setMounted] = createSignal(false)
  createComputed(() => {
    mounted()
    void options.count
    const element = options.getScrollElement()
    if (element === null || element.isConnected) {
      setAttached(() => element)
      return
    }
    setAttached(null)
    // Reported once the element is attached and laid out.
    const observer = new ResizeObserver(() => {
      if (!element.isConnected) return
      observer.disconnect()
      setAttached(() => element)
    })
    observer.observe(element)
    onCleanup(() => observer.disconnect())
  })
  const plumbing = {
    getScrollElement: attached,
    observeElementRect,
    observeElementOffset,
    scrollToFn: elementScroll,
    onChange: () => setChanged(),
  }
  const instance = new Virtualizer<Scroller, Element>({ ...options, ...plumbing })
  if (options.steady === true)
    instance.shouldAdjustScrollPositionOnItemSizeChange = (item, _delta, virtualizer) =>
      item.start < (virtualizer.scrollOffset ?? 0)
  // Every option is read here, so a new count, key or range lays the rows out again; so does a
  // scroller that appears after mounting (drawn once its data loads), which is observed from then.
  createComputed(() => {
    attached()
    instance.setOptions({ ...options, ...plumbing })
    instance._willUpdate()
    setChanged()
  })
  onMount(() => {
    setMounted(true)
    const cleanup = instance._didMount()
    instance._willUpdate()
    onCleanup(cleanup)
  })

  // Rows are measured by the key they draw, from the observer's own entry. The virtualizer's way
  // (`measureElement`) reads a row's index from the DOM, which still holds the last order while a
  // new one comes in (a page prepended, a card moved, a transition): a height then went to the
  // row that took that place, and rows overlapped. It also skips rows that appear while a scroll
  // is in progress. Until its first entry, a row has its cached or estimated height; nothing is
  // read from the layout on the way.
  const keyOf = new WeakMap<Element, Key>()
  /** Indexes by key for the keys the virtualizer was last given, built once per set of keys. */
  let places: { keys: unknown; count: number; index: Map<Key, number> } | undefined
  const placeOf = (key: Key) => {
    const { count, getItemKey } = instance.options
    if (places?.keys !== getItemKey || places.count !== count) {
      const index = new Map<Key, number>()
      for (let at = 0; at < count; at += 1) index.set(getItemKey(at), at)
      places = { keys: getItemKey, count, index }
    }
    return places.index.get(key) ?? -1
  }
  // One batch for the whole entry list: each height taken says the rows changed, and they are
  // drawn again once for all of them.
  let observer: ResizeObserver | undefined
  const resized = (entries: ReadonlyArray<ResizeObserverEntry>) =>
    batch(() => {
      for (const entry of entries) {
        const key = keyOf.get(entry.target)
        const index = key === undefined ? -1 : placeOf(key)
        const size = entry.borderBoxSize?.[0]?.blockSize ?? entry.contentRect.height
        if (index >= 0) instance.resizeItem(index, Math.round(size))
      }
    })
  onCleanup(() => observer?.disconnect())
  /** Watches a drawn row for its height, until the row's owner is disposed. */
  const measure = (element: Element, key: Key) => {
    observer ??= new ResizeObserver(resized)
    keyOf.set(element, key)
    observer.observe(element)
    onCleanup(() => observer?.unobserve(element))
  }

  return {
    instance,
    measure,
    rows: () => {
      changed()
      return instance.getVirtualItems()
    },
    total: () => {
      changed()
      return instance.getTotalSize()
    },
  }
}
