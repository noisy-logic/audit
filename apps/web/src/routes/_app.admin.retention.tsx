import { createFileRoute } from "@tanstack/solid-router"
import { AdminRetentionPage } from "../admin/retention-page.tsx"

export const Route = createFileRoute("/_app/admin/retention")({
  staticData: { screen: true },
  component: AdminRetentionPage,
})
