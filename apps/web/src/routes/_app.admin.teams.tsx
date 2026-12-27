import { createFileRoute } from "@tanstack/solid-router"
import { AdminTeamsPage } from "../admin/people-pages.tsx"

export const Route = createFileRoute("/_app/admin/teams")({
  staticData: { screen: true },
  component: AdminTeamsPage,
})
