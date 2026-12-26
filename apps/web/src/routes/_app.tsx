import { useQuery, useQueryClient } from "@tanstack/react-query"
import { createFileRoute, Outlet, redirect } from "@tanstack/react-router"
import { useEffect } from "react"
import { AppShell } from "../components/app-shell.tsx"
import { isOnline } from "@audit/web-core/connection"
import { setStoragePerson } from "@audit/web-core/person-storage"
import { registerBuiltInRealtime } from "@audit/web-core/realtime/builtin"
import { startRealtime } from "@audit/web-core/realtime/connection"
import { projectsQuery, sessionQuery } from "@audit/web-core/queries"
import { quickFindQuery } from "@audit/web-core/search"

/** The longest the shell waits for the sidebar's Recents and Projects after the session. */
const SIDEBAR_WAIT_MS = 400

/** Every route under `_app` needs a session; without one the user goes to /login. */
export const Route = createFileRoute("/_app")({
  beforeLoad: async ({ context, location }) => {
    // The sidebar's Recents and Projects, alongside the session: in before the shell first
    // renders, so the groups under them are never pushed down when they arrive. Later navigations
    // find them cached and do not wait. Tried once: the sidebar asks again itself.
    const sidebar = Promise.all([
      context.queryClient
        .ensureQueryData({ ...quickFindQuery(""), retry: false })
        .catch(() => undefined),
      context.queryClient
        .ensureQueryData({ ...projectsQuery, retry: false })
        .catch(() => undefined),
    ])
    const me = await context.queryClient.fetchQuery(sessionQuery).catch(() => null)
    if (me === null) throw redirect({ to: "/login" })
    // Never longer than a moment after the session, and not at all offline: a slow or failing
    // server must not hold the whole app back.
    if (isOnline()) {
      await Promise.race([
        sidebar,
        new Promise((resolve) => window.setTimeout(resolve, SIDEBAR_WAIT_MS)),
      ])
    }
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

  useEffect(() => {
    const stopFeatures = registerBuiltInRealtime()
    const stop = startRealtime(queryClient)
    return () => {
      stop()
      stopFeatures()
    }
  }, [queryClient])

  return (
    <AppShell me={me}>
      <Outlet />
    </AppShell>
  )
}
