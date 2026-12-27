import { isOnline } from "@audit/web-core/connection"
import { mayBeSignedIn, sessionQuery, setupStatusQuery } from "@audit/web-core/queries"
import { pendingSignOut } from "@audit/web-core/sign-out"
import { createFileRoute, redirect } from "@tanstack/solid-router"
import { strictSearch } from "../lib/search.ts"
import { SignInPage } from "../sign-in.tsx"

/**
 * `redirect`: where to go once signed in; `error`: why a provider's redirect came back;
 * `continue`: the provider's redirect found a session of its own, waiting for a yes.
 */
export interface SignInSearch {
  readonly redirect?: string
  readonly error?: string
  readonly continue?: 1
}

export const validateSignInSearch = (search: Record<string, unknown>): SignInSearch => ({
  ...(typeof search["redirect"] === "string" ? { redirect: search["redirect"] } : {}),
  ...(typeof search["error"] === "string" ? { error: search["error"] } : {}),
  // The router reads `?continue=1` as the number 1.
  ...(search["continue"] === 1 || search["continue"] === "1" ? { continue: 1 as const } : {}),
})

export const Route = createFileRoute("/sign-in")({
  validateSearch: strictSearch<SignInSearch>(validateSignInSearch),
  beforeLoad: async ({ context }) => {
    // Offline a query waits for the connection, which left the page blank: it opens at once, and
    // says the server cannot be reached. Someone still signed in here goes to the app.
    if (!isOnline()) {
      if (mayBeSignedIn() && pendingSignOut() === null) throw redirect({ to: "/" })
      return
    }
    const [me, setup] = await Promise.all([
      mayBeSignedIn() ? context.queryClient.fetchQuery(sessionQuery).catch(() => null) : null,
      context.queryClient.fetchQuery(setupStatusQuery).catch(() => null),
    ])
    if (me !== null) throw redirect({ to: "/" })
    if (setup?.needsSetup === true) throw redirect({ to: "/setup" })
  },
  component: () => {
    const search = Route.useSearch()
    return (
      <SignInPage
        redirect={search().redirect}
        error={search().error}
        continuing={search().continue === 1}
      />
    )
  },
})
