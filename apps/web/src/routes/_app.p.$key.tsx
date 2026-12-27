import { canonicalProjectHref } from "@audit/web-core/project-path"
import { createFileRoute, Outlet, redirect } from "@tanstack/solid-router"
import { ProjectScope } from "../projects/project-context.tsx"

export const Route = createFileRoute("/_app/p/$key")({
  // `/p/eng/t/1` and the bare `/p/ENG` lead to the canonical address, so keys typed by hand work.
  beforeLoad: ({ location }) => {
    const href = canonicalProjectHref(location.href)
    if (href !== null) throw redirect({ href, replace: true })
  },
  component: () => {
    const params = Route.useParams()
    return (
      <ProjectScope projectKey={params().key}>
        <Outlet />
      </ProjectScope>
    )
  },
})
