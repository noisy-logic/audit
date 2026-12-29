import { createFileRoute } from "@tanstack/solid-router"
import { PrivacyPage } from "../settings/privacy-page.tsx"

export const Route = createFileRoute("/_app/settings/privacy")({
  staticData: { screen: true },
  component: PrivacyPage,
})
