import { announce } from "@audit/web-core/announce"
import { sessionQuery, setupStatusQuery } from "@audit/web-core/queries"
import { useQuery } from "@tanstack/solid-query"
import { useRouter } from "@tanstack/solid-router"
import { createEffect, onCleanup, onMount, untrack, type Accessor } from "solid-js"

/**
 * A navigation to another page (not a filter or a panel of the same one) that no page has claimed
 * yet, with the element that had focus when it started (the sidebar link, the palette's input).
 */
let pending: { readonly opener: Element | null } | undefined
/** Stops waiting for the heading of the page that claimed the last navigation. */
let stopWatching = () => {}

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
  focusHeading(navigation.opener)
  announce(name)
}

/**
 * Focuses the page's heading, or the main area until the heading is drawn. A page can mount before
 * its tree is in the document, so nothing is assumed to be there: every change of the document
 * asks again. The first time, focus is taken from where the navigation left it
 * (`focusLeftBehind`). After that, only the element this gave focus to passes it on: from the main
 * area to the heading once it is drawn, or from a heading that was drawn again (its data came in)
 * to the new one. Focus anywhere else ends the watch for good, so a dialog, menu or card the person
 * opened later gets focus back from its own code, never from here: while an overlay closes, focus
 * rests on the page for a moment, and that is not a heading lost.
 */
const focusHeading = (opener: Element | null) => {
  // Needed for the first claim only: kept longer, it kept the page the navigation left.
  let leftFrom = opener
  let settled = false
  /** What this last focused: the heading or the main area. */
  let held: HTMLElement | null = null
  const claim = () => {
    const main = document.getElementById("main")
    if (main === null) return
    const active = document.activeElement
    const free = settled
      ? active === held || (active === document.body && held?.isConnected === false)
      : active === null || active === document.body || active === main || focusLeftBehind(leftFrom)
    settled = true
    leftFrom = null
    if (!free) return stop()
    const target = main.querySelector<HTMLElement>("[data-route-focus]") ?? main
    held = target
    if (target !== active) target.focus({ preventScroll: true })
  }
  const moved = (event: FocusEvent) => {
    if (event.target !== held) stop()
  }
  const observer = new MutationObserver(claim)
  const stop = () => {
    observer.disconnect()
    document.removeEventListener("focusin", moved)
  }
  stopWatching = stop
  claim()
  if (held === null && settled) return
  observer.observe(document.body, { childList: true, subtree: true })
  document.addEventListener("focusin", moved)
}

/**
 * Names the page: the tab reads `<page> · <workspace>`, and the page claims the navigation that
 * led to it (focus on its heading, its name announced). Every page calls it once, at its top. The
 * workspace comes from the session already loaded, signed out from the setup status the page
 * read (nothing is fetched for it).
 */
export const usePageTitle = (page: Accessor<string>) => {
  const session = useQuery(() => ({ ...sessionQuery, enabled: false }))
  const setup = useQuery(() => ({ ...setupStatusQuery, enabled: false }))
  createEffect(() => {
    const name = page()
    const workspace =
      session.data?.workspace.name ??
      (setup.isSuccess ? setup.data.workspaceName : null) ??
      undefined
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
      stopWatching()
      pending = { opener: document.activeElement }
    })
    onCleanup(stop)
  })
}
