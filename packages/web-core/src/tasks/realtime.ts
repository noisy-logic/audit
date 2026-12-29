import type { DomainEvent } from "@audit/domain/events"
import type { TaskId } from "@audit/domain/ids"
import type { BoardView, TaskCard } from "@audit/domain/tasks/schema"
import type { QueryClient } from "@tanstack/query-core"
import { syncBoardCard } from "../board/card-sync.ts"
import { keys } from "../queries.ts"
import type { RealtimeFeature } from "../realtime/cache.ts"
import { linkedEntityKeys } from "../realtime/linked.ts"
import { syncMyTask, syncProjectListRow } from "./mine.ts"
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

/**
 * Patches the event into every cached view of its board. What the event cannot say exactly (an
 * edit, a new or restored task, a move or delete of a card the view has not loaded) comes from
 * the server for that one card, never by loading the board again.
 */
const patchBoardViews = (queryClient: QueryClient, event: TaskChangedEvent) => {
  if (event.boardId === null || event.entityId === null) return
  const patchable = event.kind === "moved" || event.kind === "deleted"
  const cached = queryClient.getQueriesData<BoardView>({
    queryKey: ["board", event.boardId, "view"],
  })
  let unpatched = false
  for (const [key, view] of cached) {
    if (view === undefined) continue
    const patched = patchable ? patchBoardView(view, event) : undefined
    if (patched === undefined) unpatched = true
    else queryClient.setQueryData(key, patched)
  }
  if (unpatched)
    void syncBoardCard(
      queryClient,
      event.boardId,
      event.entityId as TaskId,
      event.version ?? undefined,
    )
}

/** My tasks and the project's task lists: the one task, asked under each set of filters. */
const patchTaskLists = (queryClient: QueryClient, event: TaskChangedEvent) => {
  if (event.entityId === null) return
  const taskId = event.entityId as TaskId
  const version = event.version ?? undefined
  void syncMyTask(queryClient, taskId, version)
  if (event.projectId !== null && event.boardId !== null)
    void syncProjectListRow(queryClient, event.projectId, event.boardId, taskId, version)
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
        ["task-list"],
        ...(event.kind === "label_changed" ? [["labels"]] : []),
      ],
    },
    TaskChanged: {
      // Board views, My tasks and task lists are patched; everything else refetches.
      apply: (queryClient, event) => {
        patchBoardViews(queryClient, event)
        patchTaskLists(queryClient, event)
      },
      invalidate: (event) => [
        ["tasks"],
        ...taskViewKeys(),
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
      ["task-list"],
      ["labels"],
      ["saved-filters"],
    ]
  },
}
