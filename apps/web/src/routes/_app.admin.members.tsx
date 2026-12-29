import { createFileRoute } from "@tanstack/solid-router"
import { AdminMembersPage } from "../admin/members-page.tsx"

export const Route = createFileRoute("/_app/admin/members")({
  staticData: { screen: true },
  component: AdminMembersPage,
})
