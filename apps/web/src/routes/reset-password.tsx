import { createFileRoute } from "@tanstack/solid-router"
import { strictSearch } from "../lib/search.ts"
import { ResetPasswordPage } from "../sign-in.tsx"

export const Route = createFileRoute("/reset-password")({
  validateSearch: strictSearch<{ token?: string }>((search) =>
    typeof search["token"] === "string" ? { token: search["token"] } : {},
  ),
  component: () => {
    const search = Route.useSearch()
    return <ResetPasswordPage token={search().token} />
  },
})
