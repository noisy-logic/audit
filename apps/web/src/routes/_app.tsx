import { useQuery, useQueryClient } from "@tanstack/react-query"
import { createFileRoute, Outlet, redirect } from "@tanstack/react-router"
import { useEffect } from "react"
import { AppShell } from "../components/app-shell.tsx"
import { setStoragePerson } from "../lib/person-storage.ts"
import { startRealtime } from "../lib/realtime.ts"
import { projectsQuery, sessionQuery } from "../lib/queries.ts"
import { quickFindQuery } from "../lib/search.ts"

/** Every route under `_app` needs a session; without one the user goes to /login. */
export const Route = createFileRoute("/_app")({
  beforeLoad: async ({ context, location }) => {
    // The sidebar's Recents and Projects, alongside the session: in before the shell first
    // renders, so the groups under them are never pushed down when they arrive. Later navigations
    // find them cached and do not wait.
    const sidebar = Promise.all([
      context.queryClient.ensureQueryData(quickFindQuery("")).catch(() => undefined),
      context.queryClient.ensureQueryData(projectsQuery).catch(() => undefined),
    ])
    const me = await context.queryClient.fetchQuery(sessionQuery).catch(() => null)
    if (me === null) throw redirect({ to: "/login" })
    await sidebar
    // Before anything renders: the stores read this person's drafts, tabs and pins.
    setStoragePerson(me.userId)
    // The workspace requires 2FA: the server refuses everything else until it is set up.
    if (me.twoFactorRequired && location.pathname !== "/settings/security") {
      throw redirect({ to: "/settings/security" })
    }
    return { me }
  },
  component: AppLayout,
})

function AppLayout() {
  const queryClient = useQueryClient()
  const { me: initial } = Route.useRouteContext()
  const me = useQuery(sessionQuery).data ?? initial

  useEffect(() => startRealtime(queryClient), [queryClient])

  return (
    <AppShell me={me}>
      <Outlet />
    </AppShell>
  )
}
