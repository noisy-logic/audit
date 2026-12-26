import { createFileRoute } from "@tanstack/react-router"
import { componentCrumbs } from "../components/extensions/crumbs.ts"
import { ComponentSettings } from "../components/extensions/component-settings.tsx"

/** A component's settings panel for the person reading it. */
export const Route = createFileRoute("/_app/settings/x/$componentId")({
  staticData: { crumb: ({ params }) => componentCrumbs(params.componentId ?? "", null) },
  component: UserComponentSettings,
})

function UserComponentSettings() {
  const { componentId } = Route.useParams()
  return <ComponentSettings componentId={componentId} panel="user" />
}
