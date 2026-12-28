import { loadBoard } from "@audit/web-core/route-data"
import { createFileRoute } from "@tanstack/solid-router"
import { BoardPage } from "../board/board-page.tsx"
import { ProjectSkeleton } from "../projects/project-context.tsx"
import { filtersOf, validateSearch, type BoardSearch } from "../board/board-search.ts"
import { strictSearch } from "../lib/search.ts"

export const Route = createFileRoute("/_app/p/$slug/board")({
  staticData: { screen: true, opens: ["project", "board"] },
  validateSearch: strictSearch<BoardSearch>(validateSearch),
  // The filters of the address it opens with; later changes are the page's own requests.
  loader: ({ context, params, location }) => {
    const search = validateSearch(location.search)
    return loadBoard(context.queryClient, params.slug, filtersOf(search), search.board)
  },
  // A slow first load shows the board's outline, not an empty frame.
  pendingComponent: ProjectSkeleton,
  component: () => {
    const search = Route.useSearch()
    const navigate = Route.useNavigate()
    return (
      <BoardPage
        search={search}
        setSearch={(next, options) =>
          void navigate({ search: next, replace: options?.replace, resetScroll: false })
        }
      />
    )
  },
})
