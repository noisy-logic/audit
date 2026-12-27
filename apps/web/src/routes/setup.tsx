import { setupStatusQuery } from "@audit/web-core/queries"
import { createFileRoute, redirect } from "@tanstack/solid-router"
import { strictSearch } from "../lib/search.ts"
import { SetupPage } from "../sign-in.tsx"

export const Route = createFileRoute("/setup")({
  validateSearch: strictSearch<{ token?: string }>((search) =>
    typeof search["token"] === "string" ? { token: search["token"] } : {},
  ),
  beforeLoad: async ({ context }) => {
    const status = await context.queryClient.fetchQuery(setupStatusQuery).catch(() => null)
    if (status?.needsSetup === false) throw redirect({ to: "/sign-in" })
  },
  component: () => {
    const search = Route.useSearch()
    return <SetupPage token={search().token} />
  },
})
