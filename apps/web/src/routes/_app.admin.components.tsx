import { createFileRoute } from "@tanstack/solid-router"
import { StorePage } from "../store/store-page.tsx"

export const Route = createFileRoute("/_app/admin/components")({
  staticData: { screen: true },
  component: StorePage,
})
