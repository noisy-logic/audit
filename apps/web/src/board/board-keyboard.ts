import { announce } from "@audit/web-core/announce"
import { waitingDeletes } from "@audit/web-core/board/delete-later"
import { cardStep, locate } from "@audit/web-core/board/model"
import { registerBoardShortcuts } from "@audit/web-core/board/shortcuts"
import { isCharacterKey, singleKeyShortcuts } from "@audit/web-core/shortcuts/keys"
import { t } from "@lingui/core/macro"
import { createEffect, on, onCleanup, onMount, type Accessor } from "solid-js"
import { fromStore } from "../lib/reactive.ts"
import type { BoardReorder } from "./board-reorder.ts"
import type { BoardSelection, LaneData } from "./board-selection.ts"

/** The board's keys, and the focus that stays on the board when a card moves away under it. */
export interface BoardKeyboard {
  /** Keys on a card's title: arrows, Home and End move; `c` adds below; `x` selects. */
  readonly titleKey: (event: KeyboardEvent, id: string) => void
  /** Escape in a quick add: back to the card `c` came from. */
  readonly quickAddEscape: () => void
  readonly onFocusIn: (event: FocusEvent) => void
  readonly onFocusOut: (event: FocusEvent) => void
  /**
   * A card's element is going (drawn again elsewhere, or its card left the board) or the menu
   * opened on it closed: when focus was on it and ends up nowhere, it goes back to the card,
   * else to the card now at its place in the column.
   */
  readonly keep: (id: string) => void
  /**
   * These cards are going (deleted from the bulk bar): once they are gone and the focus with
   * them, it goes to the card now at the place of the first of them.
   */
  readonly leave: (ids: ReadonlyArray<string>) => void
}

export const createBoardKeyboard = (options: {
  readonly data: LaneData
  readonly selection: BoardSelection
  readonly reorder: Pick<BoardReorder, "moving">
  readonly editable: Accessor<boolean>
  readonly newTask: () => void
}): BoardKeyboard => {
  const { data, selection } = options
  /** The card `c` jumped from, so Escape in the quick add goes back to it. */
  let addedFrom: string | undefined

  const titleKey = (event: KeyboardEvent, id: string) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return
    // The letters are single-key shortcuts, which the person may have turned off; arrows stay.
    if (!singleKeyShortcuts.get() && isCharacterKey(event)) return
    const step = ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End"]
    if (step.includes(event.key)) {
      event.preventDefault()
      selection.stepTo(cardStep(data.lanes(), selection.collapsed(), id, event.key))
    } else if (event.key === "c" && options.editable()) {
      event.preventDefault()
      addedFrom = id
      const column = locate(data.lanes(), id)
      if (column !== undefined) selection.quickAdds.get(column)?.focus()
    } else if (event.key === "x" && options.editable()) {
      event.preventDefault()
      selection.toggle(id, !selection.selected().has(id))
    } else if (event.key === "Escape" && selection.selected().size > 0) {
      event.preventDefault()
      selection.clear()
    }
  }
  onMount(() => {
    const stop = registerBoardShortcuts({
      n: () => {
        if (options.editable()) options.newTask()
      },
      Escape: () => selection.clear(),
    })
    onCleanup(stop)
  })

  // A card moves away under the keyboard (someone else moved it, or the menu did): focus goes to
  // the card now at its place in the column, else the board's tab stop, and the move is said.
  /** The card holding focus, where it was, and its key, to name it once it has left the board. */
  let focused: { id: string; name: string; column: string; index: number } | undefined
  /** The card that last held focus, where it was; kept when focus leaves, for `keep`. */
  let last: typeof focused
  const notePlace = (id: string) => {
    const column = locate(data.lanes(), id)
    focused =
      column === undefined
        ? undefined
        : {
            id,
            name: data.taskName(id) || (focused?.id === id ? focused.name : ""),
            column,
            index: (data.lanes()[column] ?? []).indexOf(id),
          }
    if (focused !== undefined) last = focused
  }
  const onFocusIn = (event: FocusEvent) => {
    const card =
      event.target instanceof Element ? event.target.closest<HTMLElement>("[data-task-id]") : null
    const id = card?.dataset["taskId"]
    if (id === undefined) focused = undefined
    else notePlace(id)
  }
  const onFocusOut = (event: FocusEvent) => {
    const card =
      event.target instanceof Element ? event.target.closest<HTMLElement>("[data-task-id]") : null
    if (card === null) return
    const to = event.relatedTarget
    // Into another card: its focusin notes it. Into the card's menu: focus comes back to the card.
    // Anywhere else: the person moved on.
    if (to instanceof Element && to.closest("[data-task-id], [role='menu']") !== null) return
    if (to !== null) {
      focused = undefined
      return
    }
    // Focus left for nothing: the person clicked away, unless the card's element just went.
    queueMicrotask(() => {
      if (card.isConnected) focused = undefined
    })
  }
  createEffect(
    on(
      data.lanes,
      (now) => {
        const was = focused
        if (was === undefined) return
        const column = locate(now, was.id)
        if (column === was.column || options.reorder.moving.has(was.id)) return notePlace(was.id)
        const active = document.activeElement
        if (active !== null && active !== document.body) return
        const key = data.taskName(was.id) || was.name
        const name = data.column(column)?.name
        announce(name === undefined ? t`${key} left the board.` : t`${key} moved to ${name}.`)
        focused = undefined
        focusAt(was)
      },
      { defer: true },
    ),
  )
  /**
   * Focus to the card now at `place` in its column, else that column's "Add a task", else the tab
   * stop; with no card left, to "Clear filters" over the emptied board, else the page's search,
   * which stays.
   */
  const focusAt = (place: { column: string; index: number }) => {
    const lane = data.lanes()[place.column] ?? []
    const next = lane[Math.min(place.index, lane.length - 1)]
    if (next !== undefined) return selection.focusCard(next)
    const add = selection.quickAdds.get(place.column)
    if (add?.isConnected === true) return add.focus()
    const stop = selection.tabStop()
    if (stop !== undefined) return selection.focusCard(stop)
    const target =
      document.querySelector<HTMLElement>("main [data-board-empty] button") ??
      document.querySelector<HTMLElement>("main [role=search] input")
    target?.focus()
  }
  const keep = (id: string) => settleThen(id, last?.id === id ? last : undefined)
  const leave = (ids: ReadonlyArray<string>) => {
    const lanes = data.lanes()
    const places = ids.flatMap((id) => {
      const column = locate(lanes, id)
      return column === undefined ? [] : [{ column, index: (lanes[column] ?? []).indexOf(id) }]
    })
    // The first of them on the page: the earliest column, the highest card in it.
    const order: ReadonlyArray<string> = data.columns().map((column) => column.id)
    const first = places.toSorted(
      (a, b) => order.indexOf(a.column) - order.indexOf(b.column) || a.index - b.index,
    )[0]
    if (first !== undefined) settleThen(undefined, first)
  }
  /**
   * After the redraw, and after a menu or notice that is closing handed focus back to what is
   * gone (while focus is still in one of those, it is not settled yet): when focus is nowhere,
   * to `id` if it is still on the board, else to what is now at `place`.
   */
  const settleThen = (
    id: string | undefined,
    place: { column: string; index: number } | undefined,
  ) => {
    let frames = 0
    const settle = () => {
      // The page that moved the card is placing focus itself (a keyboard drop on its grip).
      if (selection.focusing()) return
      const active = document.activeElement
      if (active !== null && active !== document.body) {
        if (active.closest("[role=menu], [role=region]") !== null && frames++ < 60)
          requestAnimationFrame(settle)
        return
      }
      const column = id === undefined ? undefined : locate(data.lanes(), id)
      if (id !== undefined && column !== undefined) {
        // Moved to another column by someone else: focus stays in its column (the effect above).
        if (place !== undefined && column !== place.column && !options.reorder.moving.has(id))
          return
        return selection.focusCard(id)
      }
      if (place !== undefined) focusAt(place)
    }
    requestAnimationFrame(settle)
  }
  // Undo of a delete: its cards come back, and focus, left on nothing by the notice, goes to the
  // first of them.
  const waiting = fromStore(waitingDeletes)
  createEffect(
    on(waiting, (now, before) => {
      const back = [...(before ?? [])].find((id) => !now.has(id) && data.tasks().has(id))
      if (back !== undefined) keep(back)
    }),
  )

  return {
    titleKey,
    quickAddEscape: () => {
      const from = addedFrom
      addedFrom = undefined
      if (from !== undefined) selection.focusCard(from)
    },
    onFocusIn,
    onFocusOut,
    keep,
    leave,
  }
}
