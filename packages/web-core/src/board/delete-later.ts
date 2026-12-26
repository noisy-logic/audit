/**
 * Deleting tasks with Undo instead of a confirmation: the cards leave every cached board view at
 * once, a notice offers Undo, and the delete is sent only when the notice goes away: its time ran
 * out (paused while it is hovered or focused) or it was closed. Undo
 * puts the cards back where they were; nothing reached the server. Closing the page sends what is
 * still waiting.
 */
import { plural, t } from "@lingui/core/macro"
import type { QueryClient } from "@tanstack/query-core"
import type { BoardId, TaskId } from "@audit/domain/ids"
import type { BoardView } from "@audit/domain/tasks/schema"
import { callApi } from "../api.ts"
import { invalidateTasks } from "../actions/run.ts"
import { toast } from "../toast.ts"

/** How long Undo is offered, at least, before the delete is sent. */
export const UNDO_MS = 8000

/** The view without `ids`, each column's count and over-limit flag following. */
export const withoutTasks = (view: BoardView, ids: ReadonlySet<string>): BoardView => ({
  ...view,
  columns: view.columns.map((column) => {
    const tasks = column.tasks.filter((task) => !ids.has(task.id))
    if (tasks.length === column.tasks.length) return column
    const taskCount = column.taskCount - (column.tasks.length - tasks.length)
    return {
      ...column,
      tasks,
      taskCount,
      overWipLimit: column.wipLimit !== null && taskCount > column.wipLimit,
    }
  }),
})

const waiting = new Set<() => void>()
let flushing = false

const flushOnLeave = () => {
  if (flushing || typeof window === "undefined") return
  flushing = true
  window.addEventListener("pagehide", () => {
    for (const send of waiting) send()
  })
}

/**
 * Deletes `tasks` of the board after `UNDO_MS`, offering Undo meanwhile. `label` names a single
 * task in the notice ("Deleted OPS-12").
 */
export const deleteTasksLater = (
  queryClient: QueryClient,
  boardId: BoardId,
  taskIds: ReadonlyArray<TaskId>,
  label: string,
): void => {
  flushOnLeave()
  const ids = new Set<string>(taskIds)
  const viewsKey = ["board", boardId, "view"] as const
  const snapshot = queryClient.getQueriesData<BoardView>({ queryKey: viewsKey })
  for (const [key, view] of snapshot) {
    if (view !== undefined) queryClient.setQueryData(key, withoutTasks(view, ids))
  }
  let settled = false
  const send = () => {
    if (settled) return
    settled = true
    waiting.delete(send)
    void callApi((api) => api.tasks.bulkDelete({ payload: { taskIds: [...taskIds] } })).then(
      () => invalidateTasks(queryClient),
      () => {
        toast({ tone: "error", title: t`Could not delete. The tasks are back on the board.` })
        return queryClient.invalidateQueries({ queryKey: viewsKey })
      },
    )
  }
  const undo = () => {
    if (settled) return
    settled = true
    waiting.delete(send)
    for (const [key, view] of snapshot) {
      if (view !== undefined) queryClient.setQueryData(key, view)
    }
    // Anything that changed on the board meanwhile comes back with the refetch.
    void queryClient.invalidateQueries({ queryKey: viewsKey })
  }
  waiting.add(send)
  toast({
    title:
      taskIds.length === 1
        ? t`Deleted ${label}`
        : plural(taskIds.length, { one: "Deleted # task", other: "Deleted # tasks" }),
    duration: UNDO_MS,
    action: { label: t`Undo`, onClick: undo },
    onExpire: send,
  })
}
