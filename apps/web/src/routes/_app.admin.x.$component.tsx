import { createFileRoute } from "@tanstack/solid-router"
import { ComponentSettingsPage } from "../components/component-settings.tsx"

/** An installed component's workspace settings, drawn by the component. */
export const Route = createFileRoute("/_app/admin/x/$component")({
  staticData: { screen: true },
  component: () => {
    const params = Route.useParams()
    return <ComponentSettingsPage componentId={params().component} scope="workspace" />
  },
})
