import { setupStatusQuery } from "@audit/web-core/queries"
import { createFileRoute, redirect } from "@tanstack/solid-router"
import { SetupPage } from "../sign-in.tsx"

export const Route = createFileRoute("/setup")({
  validateSearch: (search: Record<string, unknown>): { token?: string } =>
    typeof search["token"] === "string" ? { token: search["token"] } : {},
  beforeLoad: async ({ context }) => {
    const status = await context.queryClient.fetchQuery(setupStatusQuery).catch(() => null)
    if (status?.needsSetup === false) throw redirect({ to: "/sign-in" })
  },
  component: () => {
    const search = Route.useSearch()
    return <SetupPage token={search().token} />
  },
})
