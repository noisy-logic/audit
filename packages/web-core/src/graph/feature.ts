import { t } from "@lingui/core/macro"
import type { WebFeature } from "../web-features.ts"

/** The graph's web half: the workspace's and each project's graph, and a doc's local graph. */
export const graphWebFeature: WebFeature = {
  id: "graph",
  navigation: [
    {
      id: "graph",
      group: "knowledge",
      label: () => t`Graph`,
      icon: "waypoints",
      path: "/graph",
      keywords: ["links"],
      places: ["sidebar", "palette"],
      after: "tags",
    },
    {
      id: "project-graph",
      group: "project",
      label: () => t`Graph`,
      icon: "waypoints",
      path: "/p/$slug/graph",
      places: ["sidebar", "palette"],
      after: "project-docs",
    },
  ],
  docsSideViews: [{ id: "graph", label: () => t`Graph`, after: "properties" }],
}
