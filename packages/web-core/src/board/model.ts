import { Option, Schema } from "effect"
import { keyBetween } from "@audit/domain/ordering"
import type { ColumnId, TaskId } from "@audit/domain/ids"
import type { ColumnCategory } from "@audit/domain/projects/schema"
import type { BoardView, TaskCard } from "@audit/domain/tasks/schema"
import { ListTasksQuery } from "@audit/domain/tasks/schema"

/** columnId -> ordered task ids. Used for drag previews; derived from the board view. */
export type Lanes = Readonly<Record<string, ReadonlyArray<string>>>

export interface MoveRequest {
  readonly taskId: TaskId
  readonly columnId: ColumnId
  /** `null`: first; left out: last, past cards this view has not loaded. */
  readonly afterTaskId?: TaskId | null
  /** Where the card shows until the server answers. */
  readonly position: string
  readonly version: number
  readonly columnCategory: ColumnCategory
}

const byPosition = (a: TaskCard, b: TaskCard) =>
  a.position < b.position ? -1 : a.position > b.position ? 1 : 0

const COLUMN_DROP_PREFIX = "column:"
export const columnDropId = (columnId: string) => `${COLUMN_DROP_PREFIX}${columnId}`
export const isColumnDrop = (id: string | number) => String(id).startsWith(COLUMN_DROP_PREFIX)
export const columnFromDrop = (id: string | number) => String(id).slice(COLUMN_DROP_PREFIX.length)

export const cardDomId = (taskId: string) => `board-card-${taskId}`

export const taskNumber = (key: string) => key.slice(key.lastIndexOf("-") + 1)

export const lanesOf = (view: BoardView): Lanes =>
  Object.fromEntries(
    view.columns.map((column) => [
      column.id,
      [...column.tasks].sort(byPosition).map((task) => task.id),
    ]),
  )

export const findTask = (view: BoardView, taskId: string): TaskCard | undefined => {
  for (const column of view.columns) {
    const task = column.tasks.find((candidate) => candidate.id === taskId)
    if (task !== undefined) return task
  }
  return undefined
}

export const locate = (lanes: Lanes, taskId: string): string | undefined =>
  Object.keys(lanes).find((columnId) => lanes[columnId]?.includes(taskId))

/** Moves a task into `toColumn`, before `overTaskId` (or at the end when null). */
export const moveInLanes = (
  lanes: Lanes,
  taskId: string,
  toColumn: string,
  overTaskId: string | null,
): Lanes => {
  const fromColumn = locate(lanes, taskId)
  if (fromColumn === undefined) return lanes
  const without = {
    ...lanes,
    [fromColumn]: (lanes[fromColumn] ?? []).filter((id) => id !== taskId),
  }
  const target = without[toColumn] ?? []
  const found = overTaskId === null ? -1 : target.indexOf(overTaskId)
  const index = found < 0 ? target.length : found
  return {
    ...without,
    [toColumn]: [...target.slice(0, index), taskId, ...target.slice(index)],
  }
}

/** Plans a move of `taskId` to its position inside `lanes[toColumn]` (already final order). */
export const planMove = (
  view: BoardView,
  lanes: Lanes,
  taskId: string,
  toColumn: string,
): MoveRequest | undefined => {
  const task = findTask(view, taskId)
  const column = view.columns.find((candidate) => candidate.id === toColumn)
  const list = lanes[toColumn]
  if (task === undefined || column === undefined || list === undefined) return undefined
  const index = list.indexOf(taskId)
  if (index < 0) return undefined
  const prevId = index > 0 ? list[index - 1] : undefined
  const nextId = index < list.length - 1 ? list[index + 1] : undefined
  const before = prevId === undefined ? null : (findTask(view, prevId)?.position ?? null)
  const after = nextId === undefined ? null : (findTask(view, nextId)?.position ?? null)
  return {
    taskId: task.id,
    columnId: column.id,
    afterTaskId: prevId === undefined ? null : (prevId as TaskId),
    position: keyBetween(before, after),
    version: task.version,
    columnCategory: column.category,
  }
}

/**
 * Replaces a card shown in the view, moving it to its target column, and recomputes counts and WIP
 * flags. A column counts its unloaded cards too, so the count moves with the card rather than being
 * recounted. A card the view does not show is already counted in some column (it sits beyond a
 * loaded page), so the view is returned unchanged; it appears when its page loads.
 */
export const placeCard = (view: BoardView, card: TaskCard): BoardView => {
  if (findTask(view, card.id) === undefined) return view
  return {
    ...view,
    columns: view.columns.map((column) => {
      const had = column.tasks.some((task) => task.id === card.id)
      const holds = column.id === card.columnId
      const others = column.tasks.filter((task) => task.id !== card.id)
      const tasks = holds ? [...others, card].sort(byPosition) : others
      const taskCount = column.taskCount + (holds ? 1 : 0) - (had ? 1 : 0)
      const overWipLimit = column.wipLimit !== null && taskCount > column.wipLimit
      return { ...column, tasks, taskCount, overWipLimit }
    }),
  }
}

export const optimisticMove = (view: BoardView, request: MoveRequest): BoardView => {
  const task = findTask(view, request.taskId)
  if (task === undefined) return view
  return placeCard(view, {
    ...task,
    columnId: request.columnId,
    columnCategory: request.columnCategory,
    position: request.position,
  })
}

const decodeQuery = Schema.decodeUnknownOption(ListTasksQuery)

/** The address's due bounds go to the server as dates, which reads them with `new Date`. */
const dueKeys: Readonly<Record<string, true>> = { dueAfter: true, dueBefore: true }

/**
 * Search params for the board route, each filter on its own: a value the server would refuse (an
 * unknown priority, an id that is no id, a due bound that is no date) is dropped, and the other
 * filters stay.
 */
export const validateBoardSearch = (search: Record<string, unknown>): ListTasksQuery => {
  const kept: Record<string, unknown> = {}
  for (const key of Object.keys(ListTasksQuery.fields)) {
    const value = search[key]
    if (value === undefined) continue
    if (dueKeys[key] === true && Number.isNaN(new Date(String(value)).getTime())) continue
    const one = decodeQuery({ [key]: value })
    if (Option.isSome(one)) Object.assign(kept, one.value)
  }
  return Option.getOrElse(decodeQuery(kept), (): ListTasksQuery => ({}))
}

/**
 * Which droppables a keyboard step may land on. Left and Right go to another column: the card's
 * own column is left out, as its drop zone starts left of its cards and would swallow the first
 * step back. Up and Down stay among the cards of the card's column.
 */
export const keyboardTarget = (lanes: Lanes, activeId: string, horizontal: boolean) => {
  const column = locate(lanes, activeId)
  return (id: string | number): boolean => {
    if (String(id) === activeId) return true
    const target = isColumnDrop(id) ? columnFromDrop(id) : locate(lanes, String(id))
    return horizontal ? target !== column : target === column && !isColumnDrop(id)
  }
}

/**
 * The card a navigation key moves focus to from `taskId`: Up and Down within its column, Home
 * and End to the column's ends, Left and Right to the nearest column with cards (skipping
 * `hidden` ones, collapsed), at the same place or that column's last card. `undefined` when
 * there is nowhere to go.
 */
export const cardStep = (
  lanes: Lanes,
  hidden: ReadonlySet<string>,
  taskId: string,
  key: string,
): string | undefined => {
  const columns = Object.keys(lanes).filter((id) => !hidden.has(id))
  const column = locate(lanes, taskId)
  if (column === undefined) return undefined
  const list = lanes[column] ?? []
  const index = list.indexOf(taskId)
  switch (key) {
    case "ArrowDown":
      return list[index + 1]
    case "ArrowUp":
      return list[index - 1]
    case "Home":
      return list[0]
    case "End":
      return list.at(-1)
    case "ArrowLeft":
    case "ArrowRight": {
      const delta = key === "ArrowRight" ? 1 : -1
      for (let at = columns.indexOf(column) + delta; at >= 0 && at < columns.length; at += delta) {
        const cards = lanes[columns[at]!] ?? []
        if (cards.length > 0) return cards[Math.min(index, cards.length - 1)]
      }
      return undefined
    }
    default:
      return undefined
  }
}

/**
 * Where a dragged card would land, for the announcement of each keyboard step: its column, and
 * its place there counting from 1 (the card it is over, or its own place over the column).
 */
export const dropPosition = (lanes: Lanes, activeId: string, overId: string | null) => {
  const column = locate(lanes, activeId)
  const list = column === undefined ? [] : (lanes[column] ?? [])
  const index =
    overId !== null && overId !== activeId && list.includes(overId)
      ? list.indexOf(overId)
      : list.indexOf(activeId)
  return { column, position: index + 1, total: list.length }
}
