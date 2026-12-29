import { loadSearch } from "@audit/web-core/route-data"
import {
  asksSomething,
  type SearchAddress,
  searchQueryOf,
  validateSearchAddress,
} from "@audit/web-core/search-page"
import { createFileRoute } from "@tanstack/solid-router"
import { strictSearch } from "../lib/search.ts"
import { RowsSkeleton } from "../home/page-skeleton.tsx"
import { SearchPage } from "../search/search-page.tsx"
import { searchableTypes } from "../shell/nav.ts"

export const Route = createFileRoute("/_app/search")({
  staticData: { screen: true },
  validateSearch: strictSearch<SearchAddress>(validateSearchAddress),
  // The words and filters it opens with; later changes are the page's own.
  loader: ({ context, location, route }) => {
    const address = validateSearchAddress(location.search)
    return loadSearch(
      context.queryClient,
      asksSomething(address) ? searchQueryOf(address, searchableTypes(route)) : null,
    )
  },
  pendingComponent: RowsSkeleton,
  component: () => {
    const address = Route.useSearch()
    const navigate = Route.useNavigate()
    return (
      <SearchPage
        address={address}
        setAddress={(next, replace) => void navigate({ search: next, replace, resetScroll: false })}
      />
    )
  },
})
