import { createFileRoute } from "@tanstack/solid-router"
import { AdminMaintenancePage } from "../admin/infra-pages.tsx"

export const Route = createFileRoute("/_app/admin/maintenance")({
  staticData: { screen: true },
  component: AdminMaintenancePage,
})
