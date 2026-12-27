import { Breadcrumbs } from "@audit/kit/page"
import { cx, page } from "@audit/kit/recipes.ts"
import { labelsQuery, membersQuery } from "@audit/web-core/queries"
import { t } from "@lingui/core/macro"
import { useQuery } from "@tanstack/solid-query"
import FolderKanban from "lucide-solid/icons/folder-kanban"
import { boardColumnsQuery } from "../board/columns-query.ts"
import { projectRights, useProject } from "../projects/project-context.tsx"
import { usePageTitle } from "../shell/page-title.ts"
import { useTopBar } from "../shell/top-bar.tsx"
import { TaskDetailView } from "./task-detail.tsx"
import { createEffect, createSignal, onCleanup, Suspense } from "solid-js"
import { TaskLoader, TaskSkeleton } from "./task-loader.tsx"

/** A task on a page of its own: the address to share; the board opens it in its side panel. */
export const TaskPage = (props: { number: number; comment?: string }) => {
  const project = useProject()
  const members = useQuery(() => membersQuery)
  const labels = useQuery(() => labelsQuery(project().id))
  // Only the columns, for the status: not the board's cards.
  const board = useQuery(() => ({
    ...boardColumnsQuery(project().defaultBoardId ?? ("" as never)),
    enabled: project().defaultBoardId !== null,
  }))
  const key = () => `${project().key}-${props.number}`
  // The tab reads the task's title once it is in, as the board's open panel does.
  const [title, setTitle] = createSignal("")
  usePageTitle(() => (title() === "" ? key() : `${key()} ${title()}`))
  useTopBar({
    crumbs: () => (
      <Breadcrumbs
        label={t`Breadcrumb`}
        type={{ label: t`Projects`, href: "/projects", icon: FolderKanban }}
        object={project().name}
        objectCode={project().key}
        objectHref={`/p/${project().key}/board`}
        page={key()}
      />
    ),
    phone: { title: key(), back: { label: t`Board`, href: `/p/${project().key}/board` } },
  })
  return (
    <div class={cx(page.frame, page.directory, "flex flex-col gap-4")}>
      <h1 class="sr-only" tabIndex={-1} data-route-focus="">
        {key()}
      </h1>
      {/* Solid Query suspends while the task first loads: its outline shows meanwhile. */}
      <Suspense fallback={<TaskSkeleton />}>
        <TaskLoader project={project()} number={props.number}>
          {(task) => {
            createEffect(() => setTitle(task().title))
            onCleanup(() => setTitle(""))
            return (
              <TaskDetailView
                task={task()}
                layout="page"
                projectWritable={projectRights(project()).write}
                members={members.data ?? []}
                labels={labels.data ?? []}
                columns={board.data?.columns ?? []}
                comment={props.comment}
              />
            )
          }}
        </TaskLoader>
      </Suspense>
    </div>
  )
}
