/** A project's graph, `/p/<project>/x/graph/graph`: its filters, layout and view in the address. */
import type { ProjectViewProps } from "@audit/component-sdk/web"
import { solid } from "@audit/component-sdk/web/solid"
import { GraphScope } from "./app.tsx"
import { GraphScreen } from "./screen.tsx"

const ProjectGraph = (props: ProjectViewProps) => (
  <GraphScope>
    <GraphScreen
      project={{ id: props.projectId, slug: props.projectSlug }}
      search={props.search}
      go={(query) => props.setSearch(query, { replace: true })}
    />
  </GraphScope>
)

export default solid(ProjectGraph)
