/**
 * Editing one field of a task (its panel or page): the change shows at once in the task and on
 * every cached board, and goes back if the server refuses it. A change that crossed someone
 * else's edit is sent again on top of theirs: each request carries only the fields this person
 * changed, so nothing of the other edit is undone. The description is the exception: saved as a
 * whole, it goes again only when nobody else changed it (`saveText`), else both are offered.
 */
import { t } from "@lingui/core/macro"
import type { QueryClient } from "@tanstack/query-core"
import type { TaskId } from "@audit/domain/ids"
import type {
  BoardView,
  RichDoc,
  TaskCard,
  TaskDetail,
  UpdateTaskInput,
} from "@audit/domain/tasks/schema"
import { callApi } from "../api.ts"
import { placeCard } from "../board/model.ts"
import { errorKind, validationField } from "../errors.ts"
import { keys, taskDetailQuery } from "../queries.ts"
import { mutationOptions } from "../query.ts"
import { toast } from "../toast.ts"
import { syncMyTask, syncProjectListRow } from "./mine.ts"
import { sendRequest } from "../writes.ts"
import { sameDoc, saveText, TextConflict, type TextBase } from "../text-conflict.ts"

/** The fields of a patch, without the version it was made on. */
export type TaskPatch = Omit<UpdateTaskInput, "version">

/** A patch; with `from`, its description is saved over what its editing started from. */
export type TaskEdit = TaskPatch & { readonly from?: TextBase<RichDoc | null> }

/**
 * Saves a description written over `from`: on top of a newer version when only other fields
 * changed; a `TextConflict` when someone else changed the description meanwhile.
 */
const saveDescription = async (
  queryClient: QueryClient,
  taskId: TaskId,
  description: RichDoc | null,
  from: TextBase<RichDoc | null>,
): Promise<TaskCard> => {
  const saved = await saveText({
    base: from,
    mine: description,
    same: sameDoc,
    send: (value, version) => send(taskId, { description: value }, version),
    latest: async () => {
      const latest = await queryClient.fetchQuery({ ...taskDetailQuery(taskId), staleTime: 0 })
      return { value: latest.description, version: latest.version }
    },
  })
  // Already the text the server has: its task as it is.
  return saved ?? (await queryClient.fetchQuery({ ...taskDetailQuery(taskId), staleTime: 0 }))
}

const send = (taskId: TaskId, patch: TaskPatch, version: number | undefined) =>
  callApi((api) =>
    api.tasks.update({
      params: { taskId },
      payload: version === undefined ? patch : { ...patch, version },
    }),
  )

/**
 * Saves `patch` on the task as it was at `version`. When someone else changed the task since,
 * the patch goes again on top of their version: it carries only what this person changed, so
 * their choice is kept without undoing the other edit.
 */
export const saveTaskPatch = async (
  queryClient: QueryClient,
  taskId: TaskId,
  patch: TaskPatch,
  version: number | undefined,
): Promise<TaskCard> => {
  try {
    return await send(taskId, patch, version)
  } catch (error) {
    if (errorKind(error) !== "conflict") throw error
    const latest = await queryClient.fetchQuery({ ...taskDetailQuery(taskId), staleTime: 0 })
    return send(taskId, patch, latest.version)
  }
}

/**
 * Sends `patch` while the page closes (`pagehide`): the request leaves the browser before this
 * returns, `keepalive` so it outlives the page. The API client and the mutation start theirs a
 * few turns of the event loop later, which a closing page does not wait for. No version: only
 * the fields changed go, on top of whatever the server has, as a crossed save ends up anyway.
 */
export const sendTaskPatchNow = (taskId: TaskId, patch: TaskPatch): Promise<unknown> =>
  sendRequest(globalThis.fetch, `/api/tasks/${taskId}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(patch),
  }).then((response) => {
    if (!response.ok) throw new Error(`Not saved: ${response.status}`)
  })

/** Puts a card the server returned on every cached view of its board. */
export const placeOnBoards = (queryClient: QueryClient, card: TaskCard): void => {
  for (const [key, view] of queryClient.getQueriesData<BoardView>({
    queryKey: ["board", card.boardId, "view"],
  })) {
    if (view !== undefined) queryClient.setQueryData(key, placeCard(view, card))
  }
}

export const updateTaskMutation = (queryClient: QueryClient, taskId: TaskId) =>
  mutationOptions({
    mutationFn: ({ from, ...patch }: TaskEdit): Promise<TaskCard> =>
      from !== undefined && patch.description !== undefined
        ? saveDescription(queryClient, taskId, patch.description, from)
        : saveTaskPatch(
            queryClient,
            taskId,
            patch,
            queryClient.getQueryData<TaskDetail>(keys.task(taskId))?.version,
          ),
    onMutate: async ({ from: _from, ...patch }: TaskEdit) => {
      await queryClient.cancelQueries({ queryKey: keys.task(taskId), exact: true })
      const before = queryClient.getQueryData<TaskDetail>(keys.task(taskId))
      // A task known to be gone stays gone: writing it back would take away the "deleted" its
      // view shows, and the fields would come back for a change the server will refuse.
      const gone = errorKind(queryClient.getQueryState(keys.task(taskId))?.error) === "notFound"
      if (before !== undefined && !gone) {
        queryClient.setQueryData<TaskDetail>(keys.task(taskId), { ...before, ...patch })
      }
      return { before }
    },
    onSuccess: (card: TaskCard) => {
      queryClient.setQueryData<TaskDetail>(keys.task(taskId), (detail) =>
        detail === undefined ? detail : { ...detail, ...card },
      )
      placeOnBoards(queryClient, card)
      void queryClient.invalidateQueries({ queryKey: keys.task(taskId) })
      void queryClient.invalidateQueries({ queryKey: ["tasks"] })
      void syncMyTask(queryClient, card.id)
      void syncProjectListRow(queryClient, card.projectId, card.boardId, card.id)
    },
    onError: (error, patch, context) => {
      // Someone else's description: the task holds theirs, and the editor offers both.
      if (error instanceof TextConflict) return
      // Deleted meanwhile, or its project closed to this person: the task's view and the project
      // list ask again, learn which is gone, and say so. Nothing is written back first, which
      // would show the fields again until that answer.
      if (errorKind(error) === "notFound") {
        void queryClient.invalidateQueries({ queryKey: keys.task(taskId) })
        void queryClient.invalidateQueries({ queryKey: keys.projects, exact: true })
      } else if (context?.before !== undefined)
        queryClient.setQueryData(keys.task(taskId), context.before)
      // A title keeps what was typed in its field, with this reason beside it.
      if (patch.title !== undefined) return
      toast({ tone: "error", title: saveErrorMessage(error) })
    },
  })

/** Why a change to a task was not saved, in words. */
export const saveErrorMessage = (error: unknown): string => {
  switch (errorKind(error)) {
    case "forbidden":
      return t`You cannot edit this task.`
    case "validation":
      // The members list offers everyone in the workspace; a restricted project shows its tasks
      // only to the people it or the board is shared with.
      return validationField(error) === "assignees"
        ? t`Not assigned: that person cannot see this task. Share its project or board with them first.`
        : t`That value was not accepted.`
    case "notFound":
      return t`This task was deleted, or you no longer have access to it.`
    case "network":
      return t`Not saved: no connection. It is kept here.`
    default:
      return t`Could not save the change.`
  }
}
