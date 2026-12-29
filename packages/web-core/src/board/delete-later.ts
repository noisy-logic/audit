/**
 * Deleting tasks with Undo instead of a confirmation: the cards leave the board at once, a notice
 * offers Undo, and the delete is sent only when the notice goes away: its time ran out (paused
 * while it is hovered or focused) or it was closed. Nothing reached the server before that.
 *
 * The cards are not taken out of the cached views: they are held in `waitingDeletes`, which every
 * board leaves out of what it shows (`withoutTasks`). So a card waiting for its delete stays away
 * in a view loaded meanwhile (another filter, a refetch), and Undo puts back exactly its own cards,
 * as they are now, and not an older copy of the board. Closing the page sends what is still
 * waiting.
 */
import { plural, t } from "@lingui/core/macro"
import type { QueryClient } from "@tanstack/query-core"
import type { TaskId } from "@audit/domain/ids"
import type { BoardView } from "@audit/domain/tasks/schema"
import { announce } from "../announce.ts"
import { callApi } from "../api.ts"
import { invalidateTasks } from "../actions/run.ts"
import { createStore, type Readable } from "../store.ts"
import { toast } from "../toast.ts"

/** How long Undo is offered, at least, before the delete is sent. */
export const UNDO_MS = 10_000

/** The view without `ids`, each column's count and over-limit flag following. */
export const withoutTasks = (view: BoardView, ids: ReadonlySet<string>): BoardView => {
  if (ids.size === 0) return view
  let changed = false
  const columns = view.columns.map((column) => {
    const tasks = column.tasks.filter((task) => !ids.has(task.id))
    if (tasks.length === column.tasks.length) return column
    changed = true
    const taskCount = column.taskCount - (column.tasks.length - tasks.length)
    return {
      ...column,
      tasks,
      taskCount,
      overWipLimit: column.wipLimit !== null && taskCount > column.wipLimit,
    }
  })
  return changed ? { ...view, columns } : view
}

const waiting = createStore<ReadonlySet<string>>(new Set())

/** Tasks deleted with Undo still on offer, or on their way to the server: no board shows them. */
export const waitingDeletes: Readable<ReadonlySet<string>> = waiting

const release = (ids: ReadonlySet<string>) =>
  waiting.set(new Set([...waiting.get()].filter((id) => !ids.has(id))))

const sends = new Set<() => void>()
let flushing = false

const flushOnLeave = () => {
  if (flushing || typeof window === "undefined") return
  flushing = true
  window.addEventListener("pagehide", () => {
    for (const send of sends) send()
  })
}

/**
 * Deletes `tasks` after `UNDO_MS`, offering Undo meanwhile. `label` names a single task in the
 * notice ("Deleted OPS-12").
 */
export const deleteTasksLater = (
  queryClient: QueryClient,
  taskIds: ReadonlyArray<TaskId>,
  label: string,
): void => {
  flushOnLeave()
  const ids = new Set<string>(taskIds)
  waiting.set(new Set([...waiting.get(), ...ids]))
  let settled = false
  const send = () => {
    if (settled) return
    settled = true
    sends.delete(send)
    void callApi((api) => api.tasks.bulkDelete({ payload: { taskIds: [...taskIds] } })).then(
      // Held back until the views no longer have the cards, so they do not flash back.
      () => invalidateTasks(queryClient).finally(() => release(ids)),
      () => {
        release(ids)
        toast({ tone: "error", title: t`Could not delete. The tasks are back on the board.` })
        // The tasks may come from several boards and show on lists and My tasks: all are reloaded.
        return invalidateTasks(queryClient)
      },
    )
  }
  const undo = () => {
    if (settled) return
    settled = true
    sends.delete(send)
    release(ids)
    announce(
      taskIds.length === 1
        ? t`Restored ${label}`
        : plural(taskIds.length, { one: "Restored # task", other: "Restored # tasks" }),
    )
  }
  sends.add(send)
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
