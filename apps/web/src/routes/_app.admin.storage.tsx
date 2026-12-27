import { createFileRoute } from "@tanstack/solid-router"
import { AdminStoragePage } from "../admin/infra-pages.tsx"

export const Route = createFileRoute("/_app/admin/storage")({
  staticData: { screen: true },
  component: AdminStoragePage,
})
