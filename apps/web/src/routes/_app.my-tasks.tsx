import { loadMyTasks } from "@audit/web-core/route-data"
import { myListOrder, type MyTasksSearch, validateMyTasksSearch } from "@audit/web-core/tasks/mine"
import { createFileRoute } from "@tanstack/solid-router"
import { strictSearch } from "../lib/search.ts"
import { MyTasksPage } from "../my-tasks/my-tasks-page.tsx"
import { ProjectSkeleton } from "../projects/project-context.tsx"

export const Route = createFileRoute("/_app/my-tasks")({
  staticData: { screen: true },
  validateSearch: strictSearch<MyTasksSearch>(validateMyTasksSearch),
  // The filters, layout and order of the address it opens with; later changes are the page's own.
  loader: ({ context, location }) => {
    const search = validateMyTasksSearch(location.search)
    return loadMyTasks(context.queryClient, search, myListOrder(search))
  },
  pendingComponent: ProjectSkeleton,
  component: () => {
    const search = Route.useSearch()
    const navigate = Route.useNavigate()
    return (
      <MyTasksPage
        search={search}
        setSearch={(next, options) =>
          void navigate({ search: next, replace: options?.replace, resetScroll: false })
        }
      />
    )
  },
})
