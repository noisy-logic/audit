import { createFileRoute } from "@tanstack/solid-router"
import { ResetPasswordPage } from "../sign-in.tsx"

export const Route = createFileRoute("/reset-password")({
  validateSearch: (search: Record<string, unknown>): { token?: string } =>
    typeof search["token"] === "string" ? { token: search["token"] } : {},
  component: () => {
    const search = Route.useSearch()
    return <ResetPasswordPage token={search().token} />
  },
})
