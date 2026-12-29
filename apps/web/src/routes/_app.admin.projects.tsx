import { createFileRoute } from "@tanstack/solid-router"
import { AdminProjectsPage } from "../admin/projects-page.tsx"

export const Route = createFileRoute("/_app/admin/projects")({
  staticData: { screen: true },
  component: AdminProjectsPage,
})
