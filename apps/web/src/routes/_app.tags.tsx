import { tagTreeQuery } from "@audit/web-core/tags/queries"
import { createFileRoute } from "@tanstack/solid-router"
import { TagsPage } from "../docs/tags-page.tsx"
import { strictSearch } from "../lib/search.ts"

interface TagsSearch {
  readonly tag?: string
}

/** Every tag in use, and the docs and tasks carrying the one in `?tag=`. */
export const Route = createFileRoute("/_app/tags")({
  staticData: { screen: true, opens: ["tag"] },
  validateSearch: strictSearch<TagsSearch>((search) =>
    typeof search["tag"] === "string" && search["tag"] !== "" ? { tag: search["tag"] } : {},
  ),
  loader: ({ context }) => void context.queryClient.prefetchQuery(tagTreeQuery),
  component: () => {
    const search = Route.useSearch()
    return <TagsPage tag={() => search().tag} />
  },
})
