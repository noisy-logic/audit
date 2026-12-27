import type { Member } from "@audit/domain/identity/schema"
import type { TaskId } from "@audit/domain/ids"
import { shortTaskRef } from "@audit/domain/projects/refs"
import type { Label, ProjectSummary } from "@audit/domain/projects/schema"
import type { BoardView } from "@audit/domain/tasks/schema"
import { taskHref, taskPageHref } from "@audit/web-core/entity-links"
import { labelsQuery, projectsQuery, taskDetailQuery } from "@audit/web-core/queries"
import { useQuery } from "@tanstack/solid-query"
import { createEffect, createMemo, Show, type Accessor } from "solid-js"
import { projectRights } from "../projects/project-context.tsx"
import { TaskDetailView } from "../tasks/task-detail.tsx"
import { TaskLoader, TaskSkeleton } from "../tasks/task-loader.tsx"
import type { PanelTasks } from "./board-panel.tsx"
import { boardColumnsQuery } from "./columns-query.ts"

/** Inside one project: the address names the open task by its number (`?task=34`). */
export const numberedTasks = (options: {
  readonly project: ProjectSummary
  readonly search: Accessor<{ readonly task?: number; readonly comment?: string }>
  readonly go: (task: number | undefined, replace?: boolean) => void
  readonly writable: Accessor<boolean>
  readonly members: Accessor<ReadonlyArray<Member>>
  readonly labels: Accessor<ReadonlyArray<Label>>
  readonly columns: Accessor<BoardView["columns"]>
}): PanelTasks => ({
  open: () => options.search().task,
  comment: () => options.search().comment,
  go: (key, replace) => options.go(key === undefined ? undefined : Number(key), replace),
  keyOf: (task) => task.number,
  // Inside its own project a task is named by its number alone.
  name: (key) => shortTaskRef(Number(key)),
  href: (key) => taskHref(options.project.slug!, Number(key)),
  body: (key, onTitle) => (
    <TaskLoader project={options.project} number={Number(key)}>
      {(task) => {
        createEffect(() => onTitle(task().title))
        return (
          <TaskDetailView
            task={task()}
            projectWritable={options.writable()}
            members={options.members()}
            labels={options.labels()}
            columns={options.columns()}
            comment={options.search().comment}
          />
        )
      }}
    </TaskLoader>
  ),
})

/**
 * Where projects mix (My tasks): the address names the open task by its id (`?task=<id>`), and
 * the panel loads its project's labels and its board's columns itself.
 */
export const tasksById = (options: {
  readonly search: Accessor<{ readonly task?: string; readonly comment?: string }>
  readonly go: (task: string | undefined, replace?: boolean) => void
  readonly members: Accessor<ReadonlyArray<Member>>
}): PanelTasks => ({
  open: () => options.search().task,
  comment: () => options.search().comment,
  go: (key, replace) => options.go(key === undefined ? undefined : String(key), replace),
  keyOf: (task) => task.id,
  name: (_key, card) => card?.ref ?? (card === undefined ? "" : shortTaskRef(card.number)),
  href: (key, card) => (card === undefined ? `/t/${key}` : taskPageHref(card)),
  body: (key, onTitle) => (
    <TaskById
      taskId={String(key) as TaskId}
      comment={options.search().comment}
      members={options.members()}
      onTitle={onTitle}
    />
  ),
})

/** A task loaded by its id with its project's labels and its board's columns. */
const TaskById = (props: {
  taskId: TaskId
  comment: string | undefined
  members: ReadonlyArray<Member>
  onTitle: (title: string) => void
}) => {
  const task = useQuery(() => taskDetailQuery(props.taskId))
  const projects = useQuery(() => projectsQuery)
  const project = createMemo(() =>
    projects.data?.find((candidate) => candidate.id === task.data?.projectId),
  )
  const labels = useQuery(() => ({
    ...labelsQuery(task.data?.projectId ?? ("" as never)),
    enabled: task.data !== undefined,
    retry: false,
  }))
  const columns = useQuery(() => ({
    ...boardColumnsQuery(task.data?.boardId ?? ("" as never)),
    enabled: task.data !== undefined,
    retry: false,
  }))
  createEffect(() => {
    const title = task.data?.title
    if (title !== undefined) props.onTitle(title)
  })
  return (
    <Show when={task.data} fallback={<TaskSkeleton />}>
      {(shown) => (
        <TaskDetailView
          task={shown()}
          projectWritable={project() === undefined ? false : projectRights(project()!).write}
          members={props.members}
          labels={labels.data ?? []}
          columns={columns.data?.columns ?? []}
          comment={props.comment}
        />
      )}
    </Show>
  )
}
