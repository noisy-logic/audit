import { createFileRoute } from "@tanstack/solid-router"
import { AdminRetentionPage } from "../admin/workspace-pages.tsx"

export const Route = createFileRoute("/_app/admin/retention")({
  staticData: { screen: true },
  component: AdminRetentionPage,
})
