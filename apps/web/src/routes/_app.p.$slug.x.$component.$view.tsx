import { createFileRoute, useLocation, useRouter } from "@tanstack/solid-router"
import { ComponentProjectView } from "../components/places.tsx"
import { useProject } from "../projects/project-context.tsx"

/** A view an installed component adds to every project (`projectViews`), its query its own. */
export const Route = createFileRoute("/_app/p/$slug/x/$component/$view")({
  staticData: { screen: true },
  component: () => {
    const params = Route.useParams()
    const project = useProject()
    const location = useLocation()
    const router = useRouter()
    return (
      <ComponentProjectView
        componentId={params().component}
        view={params().view}
        projectId={project().id}
        projectSlug={params().slug}
        search={location().searchStr}
        setSearch={(search, options) => {
          const query = search.toString()
          void router.navigate({
            href: `${location().pathname}${query === "" ? "" : `?${query}`}`,
            replace: options?.replace === true,
          })
        }}
      />
    )
  },
})
