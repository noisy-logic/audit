import { createFileRoute } from "@tanstack/solid-router"
import { AdminRolesPage } from "../admin/people-pages.tsx"

export const Route = createFileRoute("/_app/admin/roles")({
  staticData: { screen: true },
  component: AdminRolesPage,
})
