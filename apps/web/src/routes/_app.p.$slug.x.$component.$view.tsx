import { createFileRoute, useLocation, useRouter } from "@tanstack/solid-router"
import { ComponentProjectViewPage } from "../components/project-view-page.tsx"

/** A view an installed component adds to every project (`projectViews`), its query its own. */
export const Route = createFileRoute("/_app/p/$slug/x/$component/$view")({
  staticData: { screen: true },
  component: () => {
    const params = Route.useParams()
    const location = useLocation()
    const router = useRouter()
    return (
      <ComponentProjectViewPage
        componentId={params().component}
        view={params().view}
        search={location().searchStr}
        setSearch={(search, options) => {
          const query = search.toString()
          void router.navigate({
            href: `${location().pathname}${query === "" ? "" : `?${query}`}`,
            replace: options?.replace === true,
            // Only the search changes: the view stays where it was scrolled.
            resetScroll: false,
          })
        }}
      />
    )
  },
})
