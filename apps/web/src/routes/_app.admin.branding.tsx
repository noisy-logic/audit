import { createFileRoute } from "@tanstack/solid-router"
import { AdminBrandingPage } from "../admin/branding-page.tsx"

export const Route = createFileRoute("/_app/admin/branding")({
  staticData: { screen: true },
  component: AdminBrandingPage,
})
