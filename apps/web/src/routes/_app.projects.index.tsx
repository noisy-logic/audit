import { loadProjectsPage } from "@audit/web-core/route-data"
import { createFileRoute } from "@tanstack/solid-router"
import { strictSearch } from "../lib/search.ts"
import { ProjectsPage } from "../projects/projects-page.tsx"

/** `new`: the "New project" dialog is open (a link can open it). */
interface ProjectsSearch {
  readonly new?: true
}

export const Route = createFileRoute("/_app/projects/")({
  staticData: { screen: true },
  validateSearch: strictSearch<ProjectsSearch>((search) =>
    search["new"] === true || search["new"] === 1 || search["new"] === "1" ? { new: true } : {},
  ),
  loader: ({ context }) => loadProjectsPage(context.queryClient),
  component: () => {
    const search = Route.useSearch()
    const navigate = Route.useNavigate()
    return (
      <ProjectsPage
        creating={search().new === true}
        onCreatingChange={(open) =>
          void navigate({ search: open ? { new: true } : {}, replace: true, resetScroll: false })
        }
      />
    )
  },
})
