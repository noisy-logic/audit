import { createFileRoute } from "@tanstack/solid-router"
import { ComponentSettingsPage } from "../components/component-settings.tsx"

/** An installed component's user settings, drawn by the component. */
export const Route = createFileRoute("/_app/settings/x/$component")({
  staticData: { screen: true },
  component: () => {
    const params = Route.useParams()
    return <ComponentSettingsPage componentId={params().component} scope="user" />
  },
})
