import { announce } from "@audit/web-core/announce"
import { readCollapsedColumns, writeCollapsedColumn } from "@audit/web-core/board/collapsed"
import { locate } from "@audit/web-core/board/model"
import { plural, t } from "@lingui/core/macro"
import { createEffect, createMemo, createSignal, type Accessor } from "solid-js"
import type { BoardData } from "./board-data.ts"

/** What selection, keys and the panel read of the cards: by id, by column, the columns. */
export type LaneData = Pick<BoardData, "tasks" | "columns" | "column" | "lanes" | "taskName">

/**
 * Where the folded columns are remembered (a board's id), and the ones folded until the person
 * folds or opens one there.
 */
export interface SelectionStore {
  readonly key: string
  readonly folded?: ReadonlyArray<string>
}

/** How the board scrolls when it moves by itself: at once when motion is reduced. */
export const scrollMotion = (): ScrollBehavior =>
  window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth"

/** Which cards are selected, which one holds the board's tab stop, which columns are folded. */
export interface BoardSelection {
  readonly selected: Accessor<ReadonlySet<string>>
  readonly clear: () => void
  /** Adds or removes one card, and says how many are selected. */
  readonly toggle: (id: string, on: boolean) => void
  /** Selects the cards between the last one picked and `id` when they share a column, else `id`. */
  readonly selectRun: (id: string) => void
  /** Selects these cards and no others, and says how many are selected. */
  readonly select: (ids: ReadonlyArray<string>) => void
  /** The card holding the board's one tab stop. */
  readonly tabStop: Accessor<string | undefined>
  readonly setActive: (id: string) => void
  readonly collapsed: Accessor<ReadonlySet<string>>
  readonly setCollapsed: (columnId: string, collapsed: boolean) => void
  /** Focuses a card's title or grip once its column has drawn it; the latest request wins. */
  readonly focusCard: (id: string | undefined, target?: "title" | "grip", column?: string) => void
  /**
   * An arrow key moves to a card. Focus is there at once when the card is drawn, so a key pressed
   * right after acts on this card, not on the one before.
   */
  readonly stepTo: (id: string | undefined) => void
  /** A `focusCard` is waiting for its card to be drawn. */
  readonly focusing: () => boolean
  /** The board's horizontal scroll area. */
  readonly board: () => HTMLElement | undefined
  readonly setBoard: (element: HTMLElement) => void
  /** Each column's way to scroll a card into view, by column id. */
  readonly reveals: Map<string, (id: string) => void>
  /** Each column's quick add field, by column id. */
  readonly quickAdds: Map<string, HTMLInputElement>
}

export const createBoardSelection = (store: SelectionStore, data: LaneData): BoardSelection => {
  const [selected, setSelected] = createSignal<ReadonlySet<string>>(new Set())
  const [active, setActive] = createSignal<string>()
  const [collapsed, setCollapsedColumns] = createSignal(
    readCollapsedColumns(store.key, store.folded),
  )
  const reveals = new Map<string, (id: string) => void>()
  const quickAdds = new Map<string, HTMLInputElement>()
  let board: HTMLElement | undefined

  // The tab stop is a card still on the board: the one last focused, else the first one.
  const tabStop = createMemo(() => {
    const current = active()
    if (current !== undefined && data.tasks().has(current)) return current
    for (const column of data.columns()) {
      if (collapsed().has(column.id)) continue
      const first = data.lanes()[column.id]?.[0]
      if (first !== undefined) return first
    }
    return undefined
  })
  // Selected cards that left the board leave the selection.
  createEffect(() => {
    const present = [...selected()].filter((id) => data.tasks().has(id))
    if (present.length !== selected().size) setSelected(new Set(present))
  })

  /** The frame of the `focusCard` in flight. */
  let focusFrame: number | undefined
  const focusCard: BoardSelection["focusCard"] = (
    id,
    target = "title",
    column = id === undefined ? undefined : locate(data.lanes(), id),
  ) => {
    if (id === undefined) return
    setActive(id)
    if (column !== undefined) reveals.get(column)?.(id)
    if (focusFrame !== undefined) cancelAnimationFrame(focusFrame)
    let tries = 0
    const attempt = () => {
      focusFrame = undefined
      const element =
        target === "title"
          ? document.getElementById(`board-card-${id}`)
          : document.querySelector<HTMLElement>(`[data-grip-for="${id}"]`)
      const inPlace = column === undefined || element?.closest(`[data-column-id="${column}"]`)
      if (element !== null && inPlace) element.focus()
      else if (tries++ < 20) focusFrame = requestAnimationFrame(attempt)
    }
    focusFrame = requestAnimationFrame(attempt)
  }

  const stepTo = (id: string | undefined) => {
    const drawn = id === undefined ? null : document.getElementById(`board-card-${id}`)
    if (drawn === null) return focusCard(id)
    if (focusFrame !== undefined) cancelAnimationFrame(focusFrame)
    focusFrame = undefined
    drawn.focus()
  }

  const choose = (next: ReadonlySet<string>) => {
    setSelected(next)
    announce(plural(next.size, { one: "# task selected", other: "# tasks selected" }))
  }
  /** The card last added to the selection, where a Shift+click run starts. */
  let anchor: string | undefined
  const toggle = (id: string, on: boolean) => {
    const next = new Set(selected())
    if (on) next.add(id)
    else next.delete(id)
    if (on) anchor = id
    choose(next)
  }
  const selectRun = (id: string) => {
    const column = locate(data.lanes(), id)
    const lane = column === undefined ? undefined : data.lanes()[column]
    const from = anchor === undefined ? -1 : (lane?.indexOf(anchor) ?? -1)
    const to = lane?.indexOf(id) ?? -1
    if (lane === undefined || from < 0 || to < 0) return toggle(id, true)
    const next = new Set(selected())
    for (const card of lane.slice(Math.min(from, to), Math.max(from, to) + 1)) next.add(card)
    choose(next)
  }

  const setCollapsed = (columnId: string, value: boolean) => {
    setCollapsedColumns(writeCollapsedColumn(store.key, columnId, value, store.folded))
    // Focus stays on the toggle, which is redrawn in the column's other shape.
    const column = data.column(columnId)?.name ?? ""
    requestAnimationFrame(() => {
      const label = value ? t`Expand ${column}` : t`${column} options`
      document
        .querySelector<HTMLElement>(`[data-column-id="${columnId}"] button[aria-label="${label}"]`)
        ?.focus()
    })
  }

  return {
    selected,
    clear: () => setSelected(new Set<string>()),
    toggle,
    selectRun,
    select: (ids) => choose(new Set(ids)),
    tabStop,
    setActive,
    collapsed,
    setCollapsed,
    focusCard,
    stepTo,
    focusing: () => focusFrame !== undefined,
    board: () => board,
    setBoard: (element) => (board = element),
    reveals,
    quickAdds,
  }
}
