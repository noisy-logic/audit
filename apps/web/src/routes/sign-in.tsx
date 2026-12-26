import { mayBeSignedIn, sessionQuery, setupStatusQuery } from "@audit/web-core/queries"
import { createFileRoute, redirect } from "@tanstack/solid-router"
import { strictSearch } from "../lib/search.ts"
import { SignInPage } from "../sign-in.tsx"

/** `redirect`: where to go once signed in; `error`: why a provider's redirect came back. */
export interface SignInSearch {
  readonly redirect?: string
  readonly error?: string
}

export const validateSignInSearch = (search: Record<string, unknown>): SignInSearch => ({
  ...(typeof search["redirect"] === "string" ? { redirect: search["redirect"] } : {}),
  ...(typeof search["error"] === "string" ? { error: search["error"] } : {}),
})

export const Route = createFileRoute("/sign-in")({
  validateSearch: strictSearch<SignInSearch>(validateSignInSearch),
  beforeLoad: async ({ context }) => {
    const [me, setup] = await Promise.all([
      mayBeSignedIn() ? context.queryClient.fetchQuery(sessionQuery).catch(() => null) : null,
      context.queryClient.fetchQuery(setupStatusQuery).catch(() => null),
    ])
    if (me !== null) throw redirect({ to: "/" })
    if (setup?.needsSetup === true) throw redirect({ to: "/setup" })
  },
  component: () => {
    const search = Route.useSearch()
    return <SignInPage redirect={search().redirect} error={search().error} />
  },
})
