import { createFileRoute } from "@tanstack/solid-router"
import { AdminTeamsPage } from "../admin/teams-page.tsx"

export const Route = createFileRoute("/_app/admin/teams")({
  staticData: { screen: true },
  component: AdminTeamsPage,
})
