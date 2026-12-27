import { createFileRoute } from "@tanstack/solid-router"
import { SecurityPage } from "../settings/security-page.tsx"

export const Route = createFileRoute("/_app/settings/security")({
  staticData: { screen: true },
  component: SecurityPage,
})
