import { canonicalProjectHref } from "@audit/web-core/project-path"
import { createFileRoute, Outlet, redirect } from "@tanstack/solid-router"
import { ProjectScope } from "../projects/project-context.tsx"

export const Route = createFileRoute("/_app/p/$slug")({
  // `/p/Engineering/t/1` and the bare `/p/engineering` lead to the canonical address.
  beforeLoad: ({ location }) => {
    const href = canonicalProjectHref(location.href)
    if (href !== null) throw redirect({ href, replace: true })
  },
  component: () => {
    const params = Route.useParams()
    return (
      <ProjectScope address={params().slug}>
        <Outlet />
      </ProjectScope>
    )
  },
})
