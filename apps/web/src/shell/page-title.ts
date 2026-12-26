import { announce } from "@audit/web-core/announce"
import { sessionQuery } from "@audit/web-core/queries"
import { useQuery } from "@tanstack/solid-query"
import { useRouter } from "@tanstack/solid-router"
import { createEffect, onCleanup, onMount, untrack, type Accessor } from "solid-js"

/**
 * A navigation to another page (not a filter or a panel of the same one) that no page has claimed
 * yet, with the element that had focus when it started (the sidebar link, the palette's input).
 */
let pending: { readonly opener: Element | null } | undefined

/**
 * Whether focus is where the navigation left it: on the page itself, on an element the old page
 * took away, on the link that started it, or still in the sidebar or a closing palette. Anything
 * else took focus on purpose (a dialog the new page opened, a field it focuses) and keeps it.
 */
const focusLeftBehind = (opener: Element | null) => {
  const active = document.activeElement
  if (active === null || active === document.body || !active.isConnected || active === opener)
    return true
  return active.closest("nav, [role='dialog']") !== null && active.closest("#main") === null
}

/**
 * The page that mounts after a navigation claims it: focus moves to its heading (or the main area)
 * and its name is announced, so a screen reader hears where they are and Tab continues from the
 * top of the new page. Nothing waits for frames or a timer: the page does it when it is there.
 */
const claimNavigation = (name: string) => {
  const navigation = pending
  if (navigation === undefined) return
  pending = undefined
  if (focusLeftBehind(navigation.opener)) {
    const target =
      document.querySelector<HTMLElement>("#main [data-route-focus]") ??
      document.getElementById("main")
    target?.focus({ preventScroll: true })
  }
  announce(name)
}

/**
 * Names the page: the tab reads `<page> · <workspace>`, and the page claims the navigation that
 * led to it (focus on its heading, its name announced). Every page calls it once, at its top. The
 * workspace comes from the session already loaded (nothing is fetched for it).
 */
export const usePageTitle = (page: Accessor<string>) => {
  const session = useQuery(() => ({ ...sessionQuery, enabled: false }))
  createEffect(() => {
    const name = page()
    const workspace = session.data?.workspace.name
    document.title = workspace === undefined ? name : `${name} · ${workspace}`
  })
  onMount(() => claimNavigation(untrack(page)))
}

/**
 * Marks every navigation to another page as pending until that page mounts and claims it. The
 * first load keeps the browser's own focus.
 */
export const followNavigation = () => {
  const router = useRouter()
  onMount(() => {
    const stop = router.subscribe("onBeforeNavigate", (event) => {
      if (!event.pathChanged || event.fromLocation === undefined) return
      pending = { opener: document.activeElement }
    })
    onCleanup(stop)
  })
}
