import { createFileRoute } from "@tanstack/solid-router"
import { AdminInvitesPage } from "../admin/invites-page.tsx"

export const Route = createFileRoute("/_app/admin/invites")({
  staticData: { screen: true },
  component: AdminInvitesPage,
})
