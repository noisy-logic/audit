import { sessionQuery, setupStatusQuery } from "@audit/web-core/queries"
import { createFileRoute, redirect } from "@tanstack/solid-router"
import { SignInPage } from "../sign-in.tsx"

export const Route = createFileRoute("/login")({
  validateSearch: (search: Record<string, unknown>): { redirect?: string } =>
    typeof search["redirect"] === "string" ? { redirect: search["redirect"] } : {},
  beforeLoad: async ({ context }) => {
    const [me, setup] = await Promise.all([
      context.queryClient.fetchQuery(sessionQuery).catch(() => null),
      context.queryClient.fetchQuery(setupStatusQuery).catch(() => null),
    ])
    if (me !== null) throw redirect({ to: "/" })
    if (setup?.needsSetup === true) throw redirect({ to: "/setup" })
  },
  component: () => {
    const search = Route.useSearch()
    return <SignInPage redirect={search().redirect} />
  },
})
