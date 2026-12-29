import { sessionQuery } from "@audit/web-core/queries"
import { loadHome } from "@audit/web-core/route-data"
import { useQuery } from "@tanstack/solid-query"
import { createFileRoute } from "@tanstack/solid-router"
import { HomePage } from "../home/home-page.tsx"
import { RowsSkeleton } from "../home/page-skeleton.tsx"

export const Route = createFileRoute("/_app/")({
  staticData: { screen: true },
  loader: ({ context }) => loadHome(context.queryClient),
  pendingComponent: () => <RowsSkeleton width="home" />,
  component: () => {
    const context = Route.useRouteContext()
    // The session as it changes (a new name), else the one the layout signed in with.
    const session = useQuery(() => ({ ...sessionQuery, enabled: false }))
    return <HomePage me={() => session.data ?? context().me} />
  },
})
