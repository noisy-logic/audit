import type { ProjectSummary } from "@audit/domain/projects/schema"
import type { TaskDetail } from "@audit/domain/tasks/schema"
import { link } from "@audit/kit/recipes.ts"
import { SkeletonText, Skeleton } from "@audit/kit/skeleton"
import { errorKind } from "@audit/web-core/errors"
import { keys, taskDetailQuery } from "@audit/web-core/queries"
import { taskByNumberQuery } from "@audit/web-core/tasks/queries"
import { t } from "@lingui/core/macro"
import { useQuery, useQueryClient } from "@tanstack/solid-query"
import { Link } from "@tanstack/solid-router"
import { createEffect, For, Match, Show, Switch, type Accessor, type JSX } from "solid-js"

/**
 * Loads the task numbered `number` in the project and keeps it current: the number finds it
 * once, then the task's own entry follows realtime changes. A task that does not exist, or is
 * hidden from the person, says so at once instead of asking again.
 */
/** A task while it loads: its title and property rows, in their places. */
export const TaskSkeleton = () => (
  <div aria-busy="true" class="flex flex-col gap-5">
    <Skeleton class="h-7 w-3/4" />
    <div class="flex flex-col gap-px">
      <For each={[0, 1, 2, 3, 4]}>{() => <Skeleton class="h-8.5" />}</For>
    </div>
    <SkeletonText lines={4} />
  </div>
)

export const TaskLoader = (props: {
  project: ProjectSummary
  number: number
  children: (task: Accessor<TaskDetail>) => JSX.Element
}) => {
  const queryClient = useQueryClient()
  const found = useQuery(() => ({
    ...taskByNumberQuery(props.project.id, props.number),
    retry: false,
    retryOnMount: false,
  }))
  createEffect(() => {
    const task = found.data
    if (task !== undefined && queryClient.getQueryData(keys.task(task.id)) === undefined) {
      queryClient.setQueryData(keys.task(task.id), task)
    }
  })
  const live = useQuery(() => ({
    ...taskDetailQuery(found.data?.id ?? ("" as TaskDetail["id"])),
    enabled: found.data !== undefined,
  }))
  const task = () => live.data ?? found.data
  /** The task was open and is gone now: deleted, or no longer visible to this person. */
  const gone = () => {
    const kind = errorKind(live.error)
    return live.isError && (kind === "notFound" || kind === "forbidden")
  }
  const missing = () => {
    const kind = errorKind(found.error)
    return kind === "notFound" || kind === "forbidden"
  }
  const Back = () => (
    <Link to="/p/$slug/board" params={{ slug: props.project.slug! }} class={link}>
      {t`Back to the board`}
    </Link>
  )
  return (
    <Switch>
      {/* In place of its fields, so nothing is edited that can no longer be saved. */}
      <Match when={gone()}>
        <div role="alert" class="flex flex-col items-center gap-2 py-8 text-center text-base">
          <p class="text-fg-strong">{t`This task was deleted.`}</p>
          <p class="text-fg-subtle">
            <Back />
          </p>
        </div>
      </Match>
      <Match when={task()}>{(current) => props.children(current)}</Match>
      <Match when={found.isError}>
        <div role="alert" class="flex flex-col items-center gap-2 py-8 text-center text-base">
          <p class="text-fg-subtle">
            {missing() ? t`Task not found.` : t`The task could not load. Check your connection.`}
          </p>
          <Show when={missing()}>
            <p>
              <Back />
            </p>
          </Show>
        </div>
      </Match>
      <Match when={true}>
        <TaskSkeleton />
      </Match>
    </Switch>
  )
}
