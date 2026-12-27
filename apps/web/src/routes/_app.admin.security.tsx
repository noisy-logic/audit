import { createFileRoute } from "@tanstack/solid-router"
import { AdminSecurityPage } from "../admin/security-page.tsx"

export const Route = createFileRoute("/_app/admin/security")({
  staticData: { screen: true },
  component: AdminSecurityPage,
})
