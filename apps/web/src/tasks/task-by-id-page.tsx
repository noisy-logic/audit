import { shortTaskRef } from "@audit/domain/projects/refs"
import type { TaskId } from "@audit/domain/ids"
import { Breadcrumbs } from "@audit/kit/page"
import { cx, page } from "@audit/kit/recipes.ts"
import { taskPageHref } from "@audit/web-core/entity-links"
import { errorKind } from "@audit/web-core/errors"
import { labelsQuery, membersQuery, taskDetailQuery } from "@audit/web-core/queries"
import { t } from "@lingui/core/macro"
import { useQuery } from "@tanstack/solid-query"
import { useNavigate } from "@tanstack/solid-router"
import FolderKanban from "lucide-solid/icons/folder-kanban"
import { createEffect, Match, Suspense, Switch, untrack } from "solid-js"
import { boardColumnsQuery } from "../board/columns-query.ts"
import { usePageTitle } from "../shell/page-title.ts"
import { useTopBar } from "../shell/top-bar.tsx"
import { StayShown } from "../lib/stay-shown.tsx"
import { TaskDetailView } from "./task-detail.tsx"
import { TaskSkeleton } from "./task-loader.tsx"

/**
 * A task opened by its id (`/t/<id>`): where a task leads for someone who may read it but not see
 * its project, whose name may be confidential. The page says "Private project" in place of the
 * name and names the task by its number alone. Someone who may see the project goes on to the
 * task's own address under it.
 */
export const TaskByIdPage = (props: { taskId: string; comment?: string }) => {
  const navigate = useNavigate()
  const task = useQuery(() => ({
    ...taskDetailQuery(props.taskId as TaskId),
    retry: false,
  }))
  // Not read while pending: the title and the top bar belong to the shell, which would leave the
  // screen until the task is in.
  const loaded = () => (task.isPending ? undefined : task.data)
  const shown = () => (loaded()?.projectSlug === null ? loaded() : undefined)
  createEffect(() => {
    const found = loaded()
    if (found === undefined || found.projectSlug === null) return
    const comment = props.comment === undefined ? "" : `?comment=${props.comment}`
    // Apart from this effect: navigating reads where the router is, which this changes.
    untrack(() => void navigate({ href: `${taskPageHref(found)}${comment}`, replace: true }))
  })
  const members = useQuery(() => membersQuery)
  const labels = useQuery(() => ({
    ...labelsQuery(shown()?.projectId ?? ("" as never)),
    enabled: shown() !== undefined,
    retry: false,
  }))
  const board = useQuery(() => ({
    ...boardColumnsQuery(shown()?.boardId ?? ("" as never)),
    enabled: shown() !== undefined,
    retry: false,
  }))
  const name = () => {
    const found = shown()
    return found === undefined ? t`Task` : shortTaskRef(found.number)
  }
  usePageTitle(() => {
    const found = shown()
    return found === undefined ? name() : `${name()} ${found.title}`
  })
  useTopBar({
    crumbs: () => (
      <Breadcrumbs
        label={t`Breadcrumb`}
        type={{ label: t`Projects`, href: "/projects", icon: FolderKanban }}
        object={t`Private project`}
        page={name()}
      />
    ),
    phone: {
      get title() {
        return name()
      },
      back: { label: t`Projects`, href: "/projects" },
    },
  })
  const missing = () => {
    const kind = errorKind(task.error)
    return kind === "notFound" || kind === "forbidden"
  }
  return (
    <div class={cx(page.frame, page.directory, "flex flex-col gap-4")}>
      <h1 class="sr-only" tabIndex={-1} data-route-focus="">
        {name()}
      </h1>
      <Suspense fallback={<TaskSkeleton />}>
        <StayShown>
          <Switch>
            <Match when={shown()}>
              {(found) => (
                <TaskDetailView
                  task={found()}
                  layout="page"
                  // Whether the project is archived is not this person's to know: the server
                  // refuses a change it does not allow.
                  projectWritable
                  members={members.data ?? []}
                  labels={labels.data ?? []}
                  columns={board.data?.columns ?? []}
                  comment={props.comment}
                />
              )}
            </Match>
            <Match when={task.isError}>
              <div role="alert" class="flex flex-col items-center gap-2 py-8 text-center text-base">
                <p class="text-fg-subtle">
                  {missing()
                    ? t`Task not found.`
                    : t`The task could not load. Check your connection.`}
                </p>
              </div>
            </Match>
            <Match when={true}>
              <TaskSkeleton />
            </Match>
          </Switch>
        </StayShown>
      </Suspense>
    </div>
  )
}
