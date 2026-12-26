import type { DomainEvent } from "@audit/domain/events"
import type { BoardView, TaskCard } from "@audit/domain/tasks/schema"
import type { QueryClient } from "@tanstack/query-core"
import { keys } from "../queries.ts"
import type { RealtimeFeature } from "../realtime/cache.ts"
import { linkedEntityKeys } from "../realtime/linked.ts"
import { taskViewKeys } from "./queries.ts"

type TaskChangedEvent = Extract<DomainEvent, { _tag: "TaskChanged" }>

const isOverWip = (wipLimit: number | null, count: number) => wipLimit !== null && count > wipLimit

const byPosition = (a: TaskCard, b: TaskCard) =>
  a.position < b.position ? -1 : a.position > b.position ? 1 : 0

/**
 * Applies a `moved` or `deleted` task event to one cached board view without refetching. Returns
 * `undefined` when the view cannot be patched exactly (the card is missing, or the target column is
 * not in the view), so the caller refetches instead.
 */
export const patchBoardView = (view: BoardView, event: TaskChangedEvent): BoardView | undefined => {
  if (event.entityId === null) return undefined
  const taskId = event.entityId
  const source = view.columns.find((column) => column.tasks.some((task) => task.id === taskId))
  const card = source?.tasks.find((task) => task.id === taskId)
  if (source === undefined || card === undefined) return undefined
  // A replayed event the view already reflects, or one older than it: nothing to apply. Replays
  // can deliver an event twice (see `resumeFrom`), so the patch must not apply it again.
  if (event.version !== undefined && event.version !== null && card.version >= event.version) {
    return event.kind === "moved" ? view : undefined
  }

  if (event.kind === "deleted") {
    return {
      ...view,
      columns: view.columns.map((column) => {
        if (column.id !== source.id) return column
        const tasks = column.tasks.filter((task) => task.id !== taskId)
        const taskCount = column.taskCount - 1
        return { ...column, tasks, taskCount, overWipLimit: isOverWip(column.wipLimit, taskCount) }
      }),
    }
  }
  if (event.kind !== "moved") return undefined

  const targetId = event.columnId ?? source.id
  const target = view.columns.find((column) => column.id === targetId)
  if (target === undefined || event.position === undefined) return undefined

  const moved: TaskCard = {
    ...card,
    columnId: target.id,
    columnCategory: event.columnCategory ?? target.category,
    position: event.position,
    version: event.version ?? card.version,
  }

  return {
    ...view,
    columns: view.columns.map((column) => {
      const isSource = column.id === source.id
      const isTarget = column.id === target.id
      if (!isSource && !isTarget) return column
      const without = column.tasks.filter((task) => task.id !== taskId)
      const tasks = isTarget ? [...without, moved].toSorted(byPosition) : without
      const taskCount = column.taskCount + (isTarget ? 1 : 0) - (isSource ? 1 : 0)
      return { ...column, tasks, taskCount, overWipLimit: isOverWip(column.wipLimit, taskCount) }
    }),
  }
}

/** Patches the event into every cached view of its board, or refetches the views it cannot. */
const patchBoardViews = (queryClient: QueryClient, event: TaskChangedEvent) => {
  if (event.boardId === null) return
  const patchable = event.kind === "moved" || event.kind === "deleted"
  const cached = queryClient.getQueriesData<BoardView>({
    queryKey: ["board", event.boardId, "view"],
  })
  for (const [key, view] of cached) {
    if (view === undefined) continue
    const patched = patchable ? patchBoardView(view, event) : undefined
    if (patched === undefined) void queryClient.invalidateQueries({ queryKey: key })
    else queryClient.setQueryData(key, patched)
  }
}

/** Boards, task lists, task details and the features' views of tasks (`taskViewKeys`). */
export const tasksRealtime: RealtimeFeature = {
  events: {
    BoardChanged: {
      invalidate: (event) => [
        ["boards"],
        ["board"],
        ["tasks"],
        ...taskViewKeys(),
        ["mine"],
        ...(event.kind === "label_changed" ? [["labels"]] : []),
      ],
    },
    TaskChanged: {
      // Board views are patched when possible; everything else refetches.
      apply: patchBoardViews,
      invalidate: (event) => [
        ["tasks"],
        ...taskViewKeys(),
        ["mine"],
        ["task", event.entityId],
        // The project's open task count changes when a task is added, removed, opened or closed.
        ...(event.kind === "updated" || event.projectId === null
          ? []
          : [keys.project(event.projectId)]),
        ...(event.entityId === null ? [] : linkedEntityKeys(event.entityId)),
      ],
    },
    CommentChanged: { invalidate: (event) => [["task", event.taskId]] },
    // The person's own saved views, changed in another of their tabs.
    SavedFiltersChanged: { invalidate: () => [["saved-filters"]] },
  },
  get liveKeys() {
    return [
      ["boards"],
      ["board"],
      ["tasks"],
      ["task"],
      ...taskViewKeys(),
      ["mine"],
      ["labels"],
      ["saved-filters"],
    ]
  },
}
