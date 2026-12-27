import { createFileRoute } from "@tanstack/solid-router"
import { ComponentProjectView } from "../components/places.tsx"
import { useProject } from "../projects/project-context.tsx"

/** A view an installed component adds to every project (`projectViews`). */
export const Route = createFileRoute("/_app/p/$slug/x/$component/$view")({
  staticData: { screen: true },
  component: () => {
    const params = Route.useParams()
    const project = useProject()
    return (
      <ComponentProjectView
        componentId={params().component}
        view={params().view}
        projectId={project().id}
        projectSlug={params().slug}
      />
    )
  },
})
