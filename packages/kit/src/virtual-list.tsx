import { createVirtualizer } from "@tanstack/solid-virtual"
import { For, type JSX } from "solid-js"
import { createAttachedRef } from "./attached.ts"
import { cx } from "./recipes.ts"

export type VirtualListProps<Item> = {
  items: ReadonlyArray<Item>
  /** Estimated row height in px; rows may be taller, they are measured. */
  estimate?: number
  label: string
  children: (item: Item, index: number) => JSX.Element
  /** Height limit of the scroll area (`h-96`, `flex-1`). */
  class?: string
}

/**
 * A long list that renders only the rows in view (plus a few), for thousands of rows. It is a
 * `list` whose items carry their position, so screen readers still say "12 of 4000".
 */
export const VirtualList = <Item,>(props: VirtualListProps<Item>) => {
  const [scroller, scrollerRef] = createAttachedRef<HTMLElement>()
  const virtualizer = createVirtualizer({
    get count() {
      return props.items.length
    },
    getScrollElement: () => scroller() ?? null,
    estimateSize: () => props.estimate ?? 45,
    overscan: 8,
  })
  return (
    <section
      ref={scrollerRef}
      class={cx("min-h-0 overflow-y-auto", props.class)}
      // A scrolling region takes focus so it can be scrolled from the keyboard (WCAG 2.1.1).
      // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex
      tabIndex={0}
      aria-label={props.label}
    >
      <ul class="relative w-full" style={{ height: `${virtualizer.getTotalSize()}px` }}>
        <For each={virtualizer.getVirtualItems()}>
          {(row) => (
            <li
              data-index={row.index}
              ref={(element) => queueMicrotask(() => virtualizer.measureElement(element))}
              aria-setsize={props.items.length}
              aria-posinset={row.index + 1}
              class="absolute inset-x-0 top-0"
              style={{ transform: `translateY(${row.start}px)` }}
            >
              {props.children(props.items[row.index] as Item, row.index)}
            </li>
          )}
        </For>
      </ul>
    </section>
  )
}
