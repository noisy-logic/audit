import { createFileRoute } from "@tanstack/solid-router"
import { ProfilePage } from "../settings/profile-page.tsx"

export const Route = createFileRoute("/_app/settings/profile")({
  staticData: { screen: true },
  component: ProfilePage,
})
