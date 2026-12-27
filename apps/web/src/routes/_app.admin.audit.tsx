import { createFileRoute } from "@tanstack/solid-router"
import { AdminAuditPage } from "../admin/records-pages.tsx"

export const Route = createFileRoute("/_app/admin/audit")({
  staticData: { screen: true },
  component: AdminAuditPage,
})
