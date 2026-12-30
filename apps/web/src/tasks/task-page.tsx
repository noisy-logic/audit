import { shortTaskRef } from "@audit/domain/projects/refs"
import { Breadcrumbs } from "@audit/kit/page"
import { cx, page } from "@audit/kit/recipes.ts"
import { labelsQuery, membersQuery } from "@audit/web-core/queries"
import { t } from "@lingui/core/macro"
import { useQuery } from "@tanstack/solid-query"
import FolderKanban from "lucide-solid/icons/folder-kanban"
import { boardColumnsQuery } from "../board/columns-query.ts"
import { useProject } from "../projects/project-context.tsx"
import { usePageTitle } from "../shell/page-title.ts"
import { useTopBar } from "../shell/top-bar.tsx"
import { StayShown } from "../lib/stay-shown.tsx"
import { TaskDetailView } from "./task-detail.tsx"
import { createEffect, createSignal, onCleanup, Show, Suspense } from "solid-js"
import { TaskLoader, TaskSkeleton } from "./task-loader.tsx"
import { TaskRef } from "./task-ref.tsx"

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
  // The tab reads the task's title once it is in, as the board's open panel does.
  const [title, setTitle] = createSignal("")
  usePageTitle(() => {
    const named = `${project().name} ${shortTaskRef(props.number)}`
    return title() === "" ? named : `${named}: ${title()}`
  })
  useTopBar({
    crumbs: () => (
      <Breadcrumbs
        label={t`Breadcrumb`}
        type={{ label: t`Projects`, href: "/projects", icon: FolderKanban }}
        object={project().name!}
        objectHref={`/p/${project().slug!}/board`}
        // The project is the crumb before: inside it, the task is `#7`.
        page={<TaskRef slug={project().slug!} number={props.number} within={project().slug!} />}
      />
    ),
    phone: {
      // `#7`, as in the trail: the project's name, the board the back button goes to, would cut it.
      get title() {
        return shortTaskRef(props.number)
      },
      get back() {
        return { label: t`Board`, href: `/p/${project().slug!}/board` }
      },
    },
  })
  return (
    <div class={cx(page.frame, page.directory, "flex flex-col gap-4")}>
      {/* The project, the task's number and its title, as a person names it ("Engineering #256"). */}
      <h1 class="sr-only" tabIndex={-1} data-route-focus="">
        {project().name} {shortTaskRef(props.number)}
        <Show when={title()}>{(shown) => `: ${shown()}`}</Show>
      </h1>
      {/* Solid Query suspends while the task first loads: its outline shows meanwhile. */}
      <Suspense fallback={<TaskSkeleton />}>
        <StayShown>
          <TaskLoader project={project()} number={props.number}>
            {(task) => {
              createEffect(() => setTitle(task().title))
              onCleanup(() => setTitle(""))
              return (
                <TaskDetailView
                  task={task()}
                  layout="page"
                  projectWritable={project().status === "active"}
                  members={members.data ?? []}
                  labels={labels.data ?? []}
                  columns={board.data?.columns ?? []}
                  comment={props.comment}
                />
              )
            }}
          </TaskLoader>
        </StayShown>
      </Suspense>
    </div>
  )
}
