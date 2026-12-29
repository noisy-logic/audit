import { createFileRoute } from "@tanstack/solid-router"
import { AdminEmailPage } from "../admin/email-page.tsx"

export const Route = createFileRoute("/_app/admin/email")({
  staticData: { screen: true },
  component: AdminEmailPage,
})
