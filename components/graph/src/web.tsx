/**
 * The graph's web half. Each place loads its own code when it is first shown: the workspace's
 * graph, a project's and a doc's in the docs side pane. The drawing (Sigma, Graphology) and its
 * layout worker load only once a graph is drawn.
 */
import { defineWeb, lazy } from "@audit/component-sdk/web"

export default defineWeb({
  pages: { "/": lazy(() => import("./web/page.tsx")) },
  projectViews: { graph: lazy(() => import("./web/project-view.tsx")) },
  sideViews: { graph: lazy(() => import("./web/side.tsx")) },
})
