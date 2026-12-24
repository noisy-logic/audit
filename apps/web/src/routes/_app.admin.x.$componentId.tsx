import { createFileRoute } from "@tanstack/react-router"
import { componentCrumbs } from "../components/extensions/crumbs.ts"
import { ComponentSettings } from "../components/extensions/component-settings.tsx"

/** A component's settings panel for the whole workspace, in the admin console. */
export const Route = createFileRoute("/_app/admin/x/$componentId")({
  staticData: { crumb: ({ params }) => componentCrumbs(params.componentId ?? "", null) },
  component: WorkspaceComponentSettings,
})

function WorkspaceComponentSettings() {
  const { componentId } = Route.useParams()
  return <ComponentSettings componentId={componentId} panel="workspace" />
}
