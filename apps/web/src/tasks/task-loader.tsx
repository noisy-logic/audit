import type { ProjectSummary } from "@audit/domain/projects/schema"
import type { TaskDetail } from "@audit/domain/tasks/schema"
import { Button } from "@audit/kit/button"
import { link } from "@audit/kit/recipes.ts"
import { SkeletonText, Skeleton } from "@audit/kit/skeleton"
import { copyText } from "@audit/web-core/actions/run"
import { errorKind } from "@audit/web-core/errors"
import { type Notice, toast } from "@audit/web-core/toast"
import { keys, taskDetailQuery } from "@audit/web-core/queries"
import { taskByNumberQuery } from "@audit/web-core/tasks/queries"
import { t } from "@lingui/core/macro"
import { useQuery, useQueryClient } from "@tanstack/solid-query"
import { Link } from "@tanstack/solid-router"
import {
  createContext,
  createEffect,
  createSignal,
  ErrorBoundary,
  For,
  Match,
  onCleanup,
  Show,
  Switch,
  type Accessor,
  type JSX,
} from "solid-js"

/** What the fields of a task learn from its loader when the task goes away under them. */
interface TaskGone {
  /** The open task was deleted, or hidden from this person, since it opened. */
  readonly gone: Accessor<boolean>
  /** Hands over a title typed and not saved, for the notice that takes the fields' place. */
  readonly keepUnsent: (title: string) => void
}

/**
 * Read by the title when its field goes: once the task is gone nothing can be saved, and the
 * fields' own props may not be read any more (they belong to a `Match` that has turned false).
 * Outside a loader (a task opened by its id) the task is never gone.
 */
export const TaskGoneContext = createContext<TaskGone>({
  gone: () => false,
  keepUnsent: () => undefined,
})

/**
 * A title that never reached the server, held in a notice until dismissed. One notice per title:
 * the field and the "deleted" notice may both hand the same one over as they go.
 */
export const unsavedTitleNotice = (title: string): Notice => ({
  id: `unsaved-title:${title}`,
  tone: "error",
  title: t`Title not saved: “${title}”`,
  duration: Number.POSITIVE_INFINITY,
})

/** A task while it loads: its title and property rows, in their places. */
export const TaskSkeleton = () => (
  <div aria-busy="true" class="flex flex-col gap-5">
    {/* The shapes say nothing to a screen reader; this does. */}
    <p class="sr-only">{t`Loading task…`}</p>
    <Skeleton class="h-7 w-3/4" />
    <div class="flex flex-col gap-px">
      <For each={[0, 1, 2, 3, 4]}>{() => <Skeleton class="h-8.5" />}</For>
    </div>
    <SkeletonText lines={4} />
  </div>
)

/** In place of the fields when they could not be drawn: the panel or page around stays. */
const Failed = () => (
  <div role="alert" class="flex flex-col items-center gap-2 py-8 text-center text-base">
    <p class="text-fg-subtle">{t`The task could not load. Check your connection.`}</p>
  </div>
)

/**
 * Loads the task numbered `number` in the project and keeps it current: the number finds it
 * once, then the task's own entry follows realtime changes. A task that does not exist, or is
 * hidden from the person, says so at once instead of asking again. A task that goes away while it
 * is open says so in place of its fields, with a title typed and not saved still there to copy.
 */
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
  const [unsent, setUnsent] = createSignal<string>()
  // Gone may mean the whole project closed to this person: the project list asks again, and the
  // page says "Project not found" in place of the board if so.
  createEffect(() => {
    if (gone()) void queryClient.invalidateQueries({ queryKey: keys.projects, exact: true })
  })
  // The notice goes (the panel closed, the project gone) with a title it still holds: a last
  // word, so it is never lost unseen.
  onCleanup(() => {
    const title = unsent()
    if (title !== undefined) toast(unsavedTitleNotice(title))
  })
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
          <Show when={unsent()}>
            {(title) => (
              <div class="flex w-full flex-col items-center gap-2">
                <p class="text-fg-subtle">{t`The title you typed was not saved:`}</p>
                <p
                  dir="auto"
                  class="w-full rounded-md bg-recessed px-3 py-2 text-start text-fg-strong select-text wrap-anywhere"
                >
                  {title()}
                </p>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => copyText(title(), t`Copied what you typed`)}
                >
                  {t`Copy what you typed`}
                </Button>
              </div>
            )}
          </Show>
          <p class="text-fg-subtle">
            <Back />
          </p>
        </div>
      </Match>
      <Match when={task()}>
        {(current) => (
          <TaskGoneContext.Provider value={{ gone, keepUnsent: setUnsent }}>
            <ErrorBoundary fallback={<Failed />}>{props.children(current)}</ErrorBoundary>
          </TaskGoneContext.Provider>
        )}
      </Match>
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
