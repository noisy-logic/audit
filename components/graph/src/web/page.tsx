/** The workspace's graph, `/x/graph/`: its filters, layout and view in the address. */
import type { PageProps } from "@audit/component-sdk/web"
import { solid, useComponent } from "@audit/component-sdk/web/solid"
import { GraphScope } from "./app.tsx"
import { GraphScreen } from "./screen.tsx"

const GraphPage = (props: PageProps) => {
  const context = useComponent()
  return (
    <GraphScope>
      <GraphScreen
        search={props.search}
        go={(query) => {
          const text = query.toString()
          context.navigate(text === "" ? "/" : `/?${text}`, { replace: true })
        }}
      />
    </GraphScope>
  )
}

export default solid(GraphPage)
