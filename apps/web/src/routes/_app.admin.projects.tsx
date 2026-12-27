import { createFileRoute } from "@tanstack/solid-router"
import { AdminProjectsPage } from "../admin/records-pages.tsx"

export const Route = createFileRoute("/_app/admin/projects")({
  staticData: { screen: true },
  component: AdminProjectsPage,
})
