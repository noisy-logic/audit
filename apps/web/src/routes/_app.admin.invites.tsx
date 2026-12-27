import { createFileRoute } from "@tanstack/solid-router"
import { AdminInvitesPage } from "../admin/people-pages.tsx"

export const Route = createFileRoute("/_app/admin/invites")({
  staticData: { screen: true },
  component: AdminInvitesPage,
})
