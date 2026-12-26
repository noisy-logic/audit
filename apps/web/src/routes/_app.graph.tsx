import { t as tMacro } from "@lingui/core/macro"
import { useLingui } from "@lingui/react/macro"
import { createFileRoute } from "@tanstack/react-router"
import { GlobalGraph } from "../components/graph/global-graph.tsx"
import { parseGraphSearch } from "../components/graph/graph-search.ts"

export const Route = createFileRoute("/_app/graph")({
  validateSearch: parseGraphSearch,
  staticData: { crumb: () => ({ label: tMacro`Graph` }), fullBleed: true },
  component: WorkspaceGraphPage,
})

function WorkspaceGraphPage() {
  const { t } = useLingui()
  const search = Route.useSearch()
  const navigate = Route.useNavigate()
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <h1 className="sr-only">{t`Graph`}</h1>
      <GlobalGraph
        projectId={null}
        search={search}
        label={t`Workspace graph`}
        onSearchChange={(patch) =>
          void navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true })
        }
      />
    </div>
  )
}
