import { isInboxView } from "@audit/web-core/inbox-views"
import { loadInbox } from "@audit/web-core/route-data"
import { createFileRoute } from "@tanstack/solid-router"
import { InboxPage } from "../inbox/inbox-page.tsx"
import type { InboxSearch } from "../inbox/inbox-rows.ts"
import { strictSearch } from "../lib/search.ts"
import { RowsSkeleton } from "../home/page-skeleton.tsx"

const validate = (search: Record<string, unknown>): InboxSearch => {
  const { view, item } = search
  return {
    ...(isInboxView(view) && view !== "all" ? { view } : {}),
    ...(typeof item === "string" && item !== "" ? { item } : {}),
  }
}

export const Route = createFileRoute("/_app/inbox")({
  staticData: { screen: true },
  validateSearch: strictSearch<InboxSearch>(validate),
  loaderDeps: ({ search }) => ({ archived: search.view === "archived" }),
  loader: ({ context, deps }) => loadInbox(context.queryClient, deps.archived),
  pendingComponent: RowsSkeleton,
  component: () => {
    const search = Route.useSearch()
    const navigate = Route.useNavigate()
    return (
      <InboxPage
        search={search}
        setSearch={(next, replace) => void navigate({ search: next, replace, resetScroll: false })}
      />
    )
  },
})
