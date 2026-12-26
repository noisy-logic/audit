import { createFileRoute } from "@tanstack/solid-router"
import { BoardPage } from "../board/board-page.tsx"
import { validateSearch } from "../board/board-search.ts"

export const Route = createFileRoute("/_app/p/$key/board")({
  staticData: { screen: true },
  validateSearch,
  component: () => {
    const search = Route.useSearch()
    const navigate = Route.useNavigate()
    return (
      <BoardPage
        search={search}
        setSearch={(next, options) => void navigate({ search: next, replace: options?.replace })}
      />
    )
  },
})
