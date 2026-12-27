import { createFileRoute } from "@tanstack/solid-router"
import { ProjectSettingsPage } from "../settings/project-settings-page.tsx"

export const Route = createFileRoute("/_app/p/$slug/settings")({
  staticData: { screen: true },
  component: ProjectSettingsPage,
})
