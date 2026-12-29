import { isOnline } from "@audit/web-core/connection"
import { setStoragePerson } from "@audit/web-core/person-storage"
import { setProfileZone, today, trackZone } from "@audit/web-core/time"
import { setTodaySource } from "@audit/kit/today.ts"
import { mayBeSignedIn, sessionQuery } from "@audit/web-core/queries"
import { registerBuiltInRealtime } from "@audit/web-core/realtime/builtin"
import { startRealtime } from "@audit/web-core/realtime/connection"
import { loadShell } from "@audit/web-core/route-data"
import { type QueryClient, useQuery, useQueryClient } from "@tanstack/solid-query"
import { createFileRoute, Outlet, redirect, useRouter } from "@tanstack/solid-router"
import {
  createComputed,
  createEffect,
  createSignal,
  getOwner,
  onCleanup,
  onMount,
  untrack,
} from "solid-js"
import { followLocale } from "../lib/locale.ts"
import { watchComponents } from "../components/watch.ts"
import { AppShell } from "../shell/app-shell.tsx"

/** The longest the shell waits for the sidebar's projects and recents after the session. */
const SIDEBAR_WAIT_MS = 400

/**
 * Every page under it needs a session; without one the person signs in first. It runs on every
 * navigation, a change of the address's search included: once the session is in the cache it
 * answers at once, without a promise, so the page stays on screen instead of waiting for it.
 */
export const Route = createFileRoute("/_app")({
  beforeLoad: ({ context, location }) => {
    const known = context.queryClient.getQueryData(sessionQuery.queryKey)
    if (known !== undefined && known !== null) return { me: known }
    return firstLoad(context.queryClient, location)
  },
  component: AppLayout,
})

/** The first load: the session, and the sidebar's lists when they come quickly. */
const firstLoad = async (
  queryClient: QueryClient,
  location: { readonly pathname: string; readonly href: string },
) => {
  const signIn = () =>
    redirect({
      to: "/sign-in",
      search: location.pathname === "/" ? {} : { redirect: location.href },
    })
  // Nobody signed in in this browser: the session is asked alone first, so a link opened signed
  // out asks nothing else the server would refuse. Once it is in, the sidebar reuses it.
  if (!mayBeSignedIn() && (await queryClient.fetchQuery(sessionQuery).catch(() => null)) === null)
    throw signIn()
  // The sidebar's lists, alongside the session: in before the shell first renders, so the
  // groups under them never move down when they arrive.
  const { session, sidebar } = loadShell(queryClient)
  const me = await session
  if (me === null) throw signIn()
  // Before anything renders: the stores read this person's pins and layout, the times their zone.
  setStoragePerson(me.userId)
  setProfileZone(me.timezone)
  // Never longer than a moment after the session, and not at all offline.
  if (isOnline()) {
    const waited = Promise.withResolvers<void>()
    window.setTimeout(waited.resolve, SIDEBAR_WAIT_MS)
    await Promise.race([sidebar, waited.promise])
  }
  return { me }
}

function AppLayout() {
  const queryClient = useQueryClient()
  const router = useRouter()
  const context = Route.useRouteContext()
  const session = useQuery(() => sessionQuery)
  const me = () => session.data ?? context().me
  const owner = getOwner()
  // Every time on the page is written in the profile's zone and is rewritten when it changes.
  const [zone, setZone] = createSignal(untrack(() => me().timezone))
  trackZone(zone)
  setTodaySource(today)
  createComputed(() => {
    const next = me().timezone
    setProfileZone(next)
    setZone(next)
  })

  onMount(() => {
    const stopFeatures = registerBuiltInRealtime()
    const stopRealtime = startRealtime(queryClient)
    const stopComponents = watchComponents({
      queryClient,
      // Apart from an effect that calls it: navigating reads where the router is, and followed, the
      // effect would run again for its own move.
      // A move within the same page (its search: an event, a filter) keeps where it was scrolled.
      navigate: (path, options) =>
        untrack(
          () =>
            void router.navigate({
              href: path,
              replace: options?.replace === true,
              resetScroll:
                new URL(path, window.location.href).pathname !== router.state.location.pathname,
            }),
        ),
      owner,
    })
    onCleanup(() => {
      stopComponents()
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
