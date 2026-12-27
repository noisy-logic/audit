import { t } from "@lingui/core/macro"
import type { Member } from "@audit/domain/identity/schema"
import type { TaskDetail, Priority } from "@audit/domain/tasks/schema"
import type { TaskId } from "@audit/domain/ids"
import { callApi } from "../api.ts"
import { bulkActionMutation, updateCardMutation } from "../board/mutations.ts"
import { taskHref } from "../entity-links.ts"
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
  taskNumberFromKey,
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
  const href = taskHref(task.projectKey, taskNumberFromKey(task.key))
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
      { id: "open", label: t`Open`, icon: "external-link", run: () => go(context, href) },
      ...(target.columns === undefined
        ? []
        : [
            {
              id: "move",
              label: t`Move to`,
              disabled: moveTo.length === 0,
              disabledReason: t`No other columns`,
              children: moveTo,
            },
          ]),
      { id: "assign", label: t`Assign to`, pending: data.members.pending, children: assignTo },
      { id: "priority", label: t`Priority`, children: priority },
      {
        id: "watch",
        label: watching === true ? t`Unwatch` : t`Watch`,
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
      {
        id: "copy-key",
        label: t`Copy key`,
        icon: "circle-check",
        run: () => copyText(task.key, t`Key copied`),
      },
    ],
    [
      {
        id: "delete",
        label: t`Delete`,
        icon: "trash-2",
        variant: "destructive",
        confirm: {
          title: t`Delete “${task.title}”?`,
          description: t`The task will be removed from its board.`,
          confirmLabel: t`Delete`,
        },
        run: () => mutate(queryClient, bulk, { _tag: "delete", taskIds: [task.id] }),
      },
    ],
  ]
}
