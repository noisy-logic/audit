import { createFileRoute } from "@tanstack/solid-router"
import { NotificationsPage } from "../settings/notifications-page.tsx"

export const Route = createFileRoute("/_app/settings/notifications")({
  staticData: { screen: true },
  component: NotificationsPage,
})
