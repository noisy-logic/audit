import { createFileRoute } from "@tanstack/solid-router"
import { AdminWorkspacePage } from "../admin/workspace-pages.tsx"

export const Route = createFileRoute("/_app/admin/workspace")({
  staticData: { screen: true },
  component: AdminWorkspacePage,
})
