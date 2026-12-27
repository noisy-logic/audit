import { createFileRoute } from "@tanstack/solid-router"
import { AdminAccessPage } from "../admin/records-pages.tsx"

export const Route = createFileRoute("/_app/admin/access")({
  staticData: { screen: true },
  component: AdminAccessPage,
})
