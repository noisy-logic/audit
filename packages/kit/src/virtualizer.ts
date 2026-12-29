import {
  elementScroll,
  observeElementOffset,
  observeElementRect,
  Virtualizer,
  type VirtualizerOptions,
} from "@tanstack/solid-virtual"
import { createComputed, createSignal, onCleanup, onMount } from "solid-js"

export type VirtualRowsOptions<Scroller extends Element> = Omit<
  VirtualizerOptions<Scroller, Element>,
  "observeElementRect" | "observeElementOffset" | "scrollToFn" | "onChange"
>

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
 * `instance` is the virtualizer (measure, scroll, read its cache); `rows()` and `total()` are
 * the reactive reads.
 */
export const createVirtualRows = <Scroller extends Element>(
  options: VirtualRowsOptions<Scroller>,
) => {
  const [changed, setChanged] = createSignal(undefined, { equals: false })
  const plumbing = {
    observeElementRect,
    observeElementOffset,
    scrollToFn: elementScroll,
    onChange: () => setChanged(),
  }
  const instance = new Virtualizer<Scroller, Element>({ ...options, ...plumbing })
  // Every option is read here, so a new count, key or range lays the rows out again.
  createComputed(() => {
    instance.setOptions({ ...options, ...plumbing })
    instance._willUpdate()
    setChanged()
  })
  onMount(() => {
    const cleanup = instance._didMount()
    instance._willUpdate()
    onCleanup(cleanup)
  })
  return {
    instance,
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
