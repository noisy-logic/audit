import { isOnline } from "@audit/web-core/connection"
import { setStoragePerson } from "@audit/web-core/person-storage"
import { projectsQuery, sessionQuery } from "@audit/web-core/queries"
import { registerBuiltInRealtime } from "@audit/web-core/realtime/builtin"
import { startRealtime } from "@audit/web-core/realtime/connection"
import { quickFindQuery } from "@audit/web-core/search"
import { useQuery, useQueryClient } from "@tanstack/solid-query"
import { createFileRoute, Outlet, redirect } from "@tanstack/solid-router"
import { createEffect, onCleanup, onMount } from "solid-js"
import { followLocale } from "../lib/locale.ts"
import { AppShell } from "../shell/app-shell.tsx"

/** The longest the shell waits for the sidebar's projects and recents after the session. */
const SIDEBAR_WAIT_MS = 400

/** Every page under it needs a session; without one the person signs in first. */
export const Route = createFileRoute("/_app")({
  beforeLoad: async ({ context, location }) => {
    // The sidebar's lists, alongside the session: in before the shell first renders, so the
    // groups under them never move down when they arrive. Tried once: the sidebar asks again.
    const sidebar = Promise.all([
      context.queryClient
        .ensureQueryData({ ...quickFindQuery(""), retry: false })
        .catch(() => undefined),
      context.queryClient
        .ensureQueryData({ ...projectsQuery, retry: false })
        .catch(() => undefined),
    ])
    const me = await context.queryClient.fetchQuery(sessionQuery).catch(() => null)
    if (me === null) {
      throw redirect({
        to: "/sign-in",
        search: location.pathname === "/" ? {} : { redirect: location.href },
      })
    }
    // Before anything renders: the stores read this person's pins and layout.
    setStoragePerson(me.userId)
    // Never longer than a moment after the session, and not at all offline.
    if (isOnline()) {
      const waited = Promise.withResolvers<void>()
      window.setTimeout(waited.resolve, SIDEBAR_WAIT_MS)
      await Promise.race([sidebar, waited.promise])
    }
    return { me }
  },
  component: AppLayout,
})

function AppLayout() {
  const queryClient = useQueryClient()
  const context = Route.useRouteContext()
  const session = useQuery(() => sessionQuery)
  const me = () => session.data ?? context().me

  onMount(() => {
    const stopFeatures = registerBuiltInRealtime()
    const stopRealtime = startRealtime(queryClient)
    onCleanup(() => {
      stopRealtime()
      stopFeatures()
    })
  })
  createEffect(() => void followLocale(me().locale, me().workspace.defaultLocale))

  return (
    <AppShell me={me}>
      <Outlet />
    </AppShell>
  )
}
