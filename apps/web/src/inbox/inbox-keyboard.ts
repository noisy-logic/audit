import type { InboxGroup } from "@audit/web-core/inbox"
import { isCharacterKey, singleKeyShortcuts } from "@audit/web-core/shortcuts/keys"
import type { Accessor } from "solid-js"
import type { Row } from "./inbox-rows.ts"

/** The list's keys: j/k or the arrows move, Home and End jump, r reads, e archives. */
export interface InboxKeyboard {
  readonly onKeyDown: (event: KeyboardEvent) => void
  /** Puts focus on the row at `index` (scrolled into view first). */
  readonly focusRow: (index: number | undefined) => void
}

export const createInboxKeyboard = (options: {
  readonly rows: Accessor<ReadonlyArray<Row>>
  /** Where the items are among the rows (the rest are days). */
  readonly itemIndexes: Accessor<ReadonlyArray<number>>
  readonly activeIndex: Accessor<number | undefined>
  readonly setActiveKey: (key: string) => void
  readonly scrollTo: (index: number) => void
  readonly scroller: Accessor<HTMLElement | undefined>
  readonly onToggleRead: (group: InboxGroup) => void
  readonly onToggleArchived: (group: InboxGroup) => void
}): InboxKeyboard => {
  const focusRow = (index: number | undefined) => {
    const row = index === undefined ? undefined : options.rows()[index]
    if (row === undefined) return
    options.setActiveKey(row.key)
    options.scrollTo(index!)
    // The row may only be drawn once scrolled to.
    requestAnimationFrame(() =>
      options
        .scroller()
        ?.querySelector<HTMLElement>(`[data-row-key="${CSS.escape(row.key)}"] [data-row-link]`)
        ?.focus(),
    )
  }
  const move = (step: number) => {
    const items = options.itemIndexes()
    const at = items.indexOf(options.activeIndex() ?? -1)
    focusRow(items[Math.min(Math.max(at + step, 0), items.length - 1)])
  }
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return
    // The letters are single-key shortcuts, which the person may have turned off; arrows stay.
    if (!singleKeyShortcuts.get() && isCharacterKey(event)) return
    const row = options.rows()[options.activeIndex() ?? -1]
    const group = row?.kind === "item" ? row.group : undefined
    const keys: Readonly<Record<string, () => void>> = {
      j: () => move(1),
      ArrowDown: () => move(1),
      k: () => move(-1),
      ArrowUp: () => move(-1),
      Home: () => focusRow(options.itemIndexes()[0]),
      End: () => focusRow(options.itemIndexes().at(-1)),
      r: () => group !== undefined && options.onToggleRead(group),
      e: () => group !== undefined && options.onToggleArchived(group),
    }
    const run = keys[event.key]
    if (run === undefined) return
    event.preventDefault()
    run()
  }
  return { onKeyDown, focusRow }
}
