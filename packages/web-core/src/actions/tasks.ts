import { t } from "@lingui/core/macro"
import type { Member } from "@audit/domain/identity/schema"
import type { TaskDetail, Priority } from "@audit/domain/tasks/schema"
import type { TaskId } from "@audit/domain/ids"
import { callApi } from "../api.ts"
import { deleteTasksLater } from "../board/delete-later.ts"
import { bulkActionMutation, updateCardMutation } from "../board/mutations.ts"
import { displayTaskRef } from "@audit/domain/projects/refs"
import { taskPageHref } from "../entity-links.ts"
import { membersQuery, taskDetailQuery } from "../queries.ts"
import {
  type ActionContext,
  absoluteHref,
  copyText,
  done,
  go,
  invalidateTasks,
  mutate,
  runAction,
} from "./run.ts"
import type { ActionGroup, EntityAction, Loaded, TargetOf } from "./types.ts"

/** What the task menu reads, loaded once the menu opens. */
export const taskActionQueries = (taskId: TaskId) => ({
  detail: taskDetailQuery(taskId),
  members: membersQuery,
})

const PRIORITIES: ReadonlyArray<Priority> = ["none", "low", "medium", "high", "urgent"]

export interface TaskActionData {
  readonly detail: Loaded<TaskDetail>
  readonly members: Loaded<ReadonlyArray<Member>>
}

/** The priority choices of the menu, "None" first. */
const priorityChoices = (): Readonly<Record<Priority, string>> => ({
  none: t`None`,
  low: t`Low`,
  medium: t`Medium`,
  high: t`High`,
  urgent: t`Urgent`,
})

export const taskActions = (
  context: ActionContext,
  target: TargetOf<"task">,
  data: TaskActionData,
): ReadonlyArray<ActionGroup> => {
  const { queryClient } = context
  const { task } = target
  const href = taskPageHref(task)
  const name = displayTaskRef(task.projectSlug, task.number, target.within)
  const { ref } = task
  const columns = target.columns ?? []
  const updateCard = updateCardMutation(queryClient, task.boardId)
  const bulk = bulkActionMutation(queryClient, task.boardId)
  const labels = priorityChoices()

  const moveTo: ReadonlyArray<EntityAction> = columns
    .filter((column) => column.id !== task.columnId)
    .map((column) => ({
      id: `move-${column.id}`,
      label: column.name,
      run: () =>
        mutate(queryClient, bulk, { _tag: "move", taskIds: [task.id], columnId: column.id }),
    }))

  const assignTo: ReadonlyArray<EntityAction> = [
    ...(task.assignees.length > 0
      ? [
          {
            id: "assign-none",
            label: t`Unassigned`,
            run: () =>
              mutate(queryClient, updateCard, {
                taskId: task.id,
                version: task.version,
                assignees: [],
              }),
          },
        ]
      : []),
    ...(data.members.data ?? []).map((member) => ({
      id: `assign-${member.userId}`,
      label: member.displayName,
      run: () =>
        mutate(queryClient, updateCard, {
          taskId: task.id,
          version: task.version,
          assignees: [member.userId],
        }),
    })),
  ]

  const priority: ReadonlyArray<EntityAction> = PRIORITIES.map((value) => ({
    id: `priority-${value}`,
    label: labels[value],
    disabled: value === task.priority,
    run: () =>
      mutate(queryClient, updateCard, { taskId: task.id, version: task.version, priority: value }),
  }))

  const watching = data.detail.data?.watching

  return [
    [
      { id: "open", label: t`Open`, icon: "panel-right-open", run: () => go(context, href) },
      ...(target.columns === undefined
        ? []
        : [
            {
              id: "move",
              label: t`Move to`,
              icon: "arrow-right-left" as const,
              disabled: moveTo.length === 0,
              disabledReason: t`No other columns`,
              children: moveTo,
            },
          ]),
      {
        id: "assign",
        label: t`Assign to`,
        icon: "user-plus",
        pending: data.members.pending,
        children: assignTo,
      },
      { id: "priority", label: t`Priority`, icon: "signal", children: priority },
      {
        id: "watch",
        label: watching === true ? t`Unwatch` : t`Watch`,
        icon: watching === true ? ("bell-off" as const) : ("bell" as const),
        pending: data.detail.pending,
        disabled: data.detail.pending,
        run: () =>
          runAction(
            () =>
              callApi((api) =>
                watching === true
                  ? api.tasks.unwatch({ params: { taskId: task.id } })
                  : api.tasks.watch({ params: { taskId: task.id } }),
              ),
            {
              invalidate: () => invalidateTasks(queryClient),
              after: () => done(watching === true ? t`Stopped watching` : t`Watching task`),
            },
          ),
      },
    ],
    [
      {
        id: "copy-link",
        label: t`Copy link`,
        icon: "copy",
        run: () => copyText(absoluteHref(href), t`Link copied`),
      },
      // A task whose project the reader may not see has no name that works outside it.
      ...(ref === null
        ? []
        : [
            {
              id: "copy-ref",
              label: t`Copy reference`,
              icon: "key-round" as const,
              run: () => copyText(ref, t`Reference copied`),
            },
          ]),
    ],
    // Only to whoever the server lets delete it: its creator as an editor, or a manager.
    task.canDelete
      ? [
          {
            // No confirmation: the task leaves the board at once and Undo brings it back.
            id: "delete",
            label: t`Delete`,
            icon: "trash-2",
            variant: "destructive",
            run: () => deleteTasksLater(queryClient, task.boardId, [task.id], name),
          },
        ]
      : [],
  ]
}
