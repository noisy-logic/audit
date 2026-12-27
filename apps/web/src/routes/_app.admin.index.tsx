import { createFileRoute } from "@tanstack/solid-router"
import { AdminOverviewPage } from "../admin/workspace-pages.tsx"

export const Route = createFileRoute("/_app/admin/")({
  staticData: { screen: true },
  component: AdminOverviewPage,
})
