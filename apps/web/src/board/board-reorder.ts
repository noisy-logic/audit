import type { ColumnId, TaskId } from "@audit/domain/ids"
import type { MenuEntry } from "@audit/kit/menu"
import { announce } from "@audit/web-core/announce"
import { locate, moveInLanes, planMove } from "@audit/web-core/board/model"
import { t } from "@lingui/core/macro"
import ArrowDown from "lucide-solid/icons/arrow-down"
import ArrowDownToLine from "lucide-solid/icons/arrow-down-to-line"
import ArrowUp from "lucide-solid/icons/arrow-up"
import ArrowUpDown from "lucide-solid/icons/arrow-up-down"
import ArrowUpToLine from "lucide-solid/icons/arrow-up-to-line"
import type { BoardData } from "./board-data.ts"
import type { BoardSelection } from "./board-selection.ts"
import { createBoardDrag, type BoardDrag, type Over } from "./drag.ts"

/** Moving cards: by drag, by the card menu's Position submenu, and the selection at once. */
export interface BoardReorder {
  readonly drag: BoardDrag
  /** Cards this page is moving itself; their move already says where they went. */
  readonly moving: ReadonlySet<string>
  /** The Position submenu of a card's menu, each entry off where the card cannot move. */
  readonly menu: (id: string) => MenuEntry
  /** Moves the selected cards to the end of a column, says so, and focuses the first one. */
  readonly moveSelected: (columnId: string) => void
  /** The same for any cards: the card menu's "Move to". */
  readonly moveTo: (ids: ReadonlyArray<string>, columnId: string) => void
}

export const createBoardReorder = (data: BoardData, selection: BoardSelection): BoardReorder => {
  const moving = new Set<string>()
  const drag = createBoardDrag({
    lanes: data.lanes,
    collapsed: selection.collapsed,
    selected: selection.selected,
    columnName: (id) => data.column(id)?.name ?? "",
    columnSize: (id) => data.column(id)?.taskCount ?? 0,
    taskName: data.taskName,
    board: selection.board,
    drop: (ids, over: Over, mode) => {
      if (ids.length > 1) {
        void data
          .moveMany({ taskIds: ids as Array<TaskId>, columnId: over.column as ColumnId })
          .catch(() => undefined)
        selection.clear()
        return
      }
      const id = ids[0] as string
      place(id, over.column, over.before === id ? null : over.before)
      // The keyboard stays on the card it carried, now in its new column.
      if (mode === "keyboard") selection.focusCard(id, "grip", over.column)
    },
  })

  /**
   * Moves one card before `before` in `column` (`null`: after its last loaded card); `false` when
   * it stays. `last` puts it after every card of the column, loaded or not.
   */
  const place = (id: string, column: string, before: string | null, last = false) => {
    const current = data.view.data
    if (current === undefined) return false
    const from = data.lanes()
    const next = moveInLanes(from, id, column, before)
    const unloaded = data.column(column)?.nextCursor !== null
    if (
      !(last && unloaded) &&
      locate(from, id) === column &&
      (from[column] ?? []).join() === (next[column] ?? []).join()
    )
      return false
    const planned = planMove(current, next, id, column)
    if (planned === undefined) return false
    // Past what is loaded, the card it would follow is not known here: the server finds the end.
    const request = last && unloaded ? { ...planned, afterTaskId: undefined } : planned
    moving.add(id)
    void data
      .move(request)
      .catch(() => undefined)
      .finally(() => moving.delete(id))
    return true
  }

  /** Up, down, to the top or the bottom of its column: the menu's way to reorder (no drag). */
  const reorder = async (id: string, to: "up" | "down" | "top" | "bottom") => {
    const column = locate(data.lanes(), id)
    if (column === undefined) return
    // The card below the last loaded one is on the next page: it loads first.
    const end = () => (data.lanes()[column] ?? []).at(-1) === id
    if (to === "down" && end()) await data.loadNext(column)
    const lane = data.lanes()[column] ?? []
    const index = lane.indexOf(id)
    if (index < 0 || (to === "down" && index === lane.length - 1)) return
    const before =
      to === "top"
        ? (lane[0] ?? null)
        : to === "up"
          ? (lane[index - 1] ?? null)
          : to === "down"
            ? (lane[index + 2] ?? null)
            : null
    if (!place(id, column, before, to === "bottom")) return
    const total = data.column(column)?.taskCount ?? lane.length
    const position = to === "top" ? 1 : to === "up" ? index : to === "down" ? index + 2 : total
    announce(t`${data.taskName(id)} is now at position ${position} of ${total}.`)
  }

  const menu = (id: string): MenuEntry => {
    const column = locate(data.lanes(), id)
    const lane = column === undefined ? [] : (data.lanes()[column] ?? [])
    const index = lane.indexOf(id)
    // Last only when nothing of the column is left to load.
    const end = index === lane.length - 1 && data.column(column)?.nextCursor === null
    return {
      type: "submenu",
      label: t`Position`,
      icon: ArrowUpDown,
      entries: [
        {
          label: t`Move to top`,
          icon: ArrowUpToLine,
          disabled: index <= 0,
          onSelect: () => void reorder(id, "top"),
        },
        {
          label: t`Move up`,
          icon: ArrowUp,
          disabled: index <= 0,
          onSelect: () => void reorder(id, "up"),
        },
        {
          label: t`Move down`,
          icon: ArrowDown,
          disabled: end,
          onSelect: () => void reorder(id, "down"),
        },
        {
          label: t`Move to bottom`,
          icon: ArrowDownToLine,
          disabled: end,
          onSelect: () => void reorder(id, "bottom"),
        },
      ],
    }
  }

  // The bulk bar goes with the selection: focus follows the first moved card, and the move is
  // said, since nothing else on screen tells a screen reader.
  const moveTo = (ids: ReadonlyArray<string>, columnId: string) => {
    const name = data.column(columnId)?.name ?? ""
    for (const id of ids) moving.add(id)
    void data
      .moveMany({ taskIds: ids as Array<TaskId>, columnId: columnId as ColumnId })
      .catch(() => undefined)
      .finally(() => ids.forEach((id) => moving.delete(id)))
    announce(
      ids.length === 1
        ? t`Moved ${data.taskName(ids[0] ?? "")} to ${name}.`
        : t`Moved ${ids.length} tasks to ${name}.`,
    )
    selection.focusCard(ids[0], "title", columnId)
  }

  const moveSelected = (columnId: string) => {
    const ids = [...selection.selected()]
    selection.clear()
    moveTo(ids, columnId)
  }

  return { drag, moving, menu, moveSelected, moveTo }
}
