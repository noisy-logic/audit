import { loadTaskList } from "@audit/web-core/route-data"
import { createFileRoute } from "@tanstack/solid-router"
import { filtersOf, listOrderOf, validateSearch, type BoardSearch } from "../board/board-search.ts"
import { strictSearch } from "../lib/search.ts"
import { ProjectSkeleton } from "../projects/project-context.tsx"
import { TaskListPage } from "../task-list/task-list-page.tsx"

export const Route = createFileRoute("/_app/p/$slug/list")({
  staticData: { screen: true },
  validateSearch: strictSearch<BoardSearch>(validateSearch),
  // The filters and order of the address it opens with; later changes are the page's own.
  loader: ({ context, params, location }) => {
    const search = validateSearch(location.search)
    return loadTaskList(context.queryClient, params.slug, filtersOf(search), listOrderOf(search))
  },
  pendingComponent: ProjectSkeleton,
  component: () => {
    const search = Route.useSearch()
    const navigate = Route.useNavigate()
    return (
      <TaskListPage
        search={search}
        setSearch={(next, options) =>
          void navigate({ search: next, replace: options?.replace, resetScroll: false })
        }
      />
    )
  },
})
