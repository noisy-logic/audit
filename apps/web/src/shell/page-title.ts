import { announce } from "@audit/web-core/announce"
import { sessionQuery } from "@audit/web-core/queries"
import { useQuery } from "@tanstack/solid-query"
import { useRouter } from "@tanstack/solid-router"
import { createEffect, createSignal, onCleanup, onMount, type Accessor } from "solid-js"

/** The page's own name, as the open page sets it; read after a navigation to announce it. */
const [pageName, setPageName] = createSignal("")

/**
 * Names the page: the tab reads `<page> · <workspace>`, and a navigation announces the page. The
 * workspace comes from the session already loaded (nothing is fetched for it).
 */
export const usePageTitle = (page: Accessor<string>) => {
  const session = useQuery(() => ({ ...sessionQuery, enabled: false }))
  createEffect(() => {
    const name = page()
    const workspace = session.data?.workspace.name
    setPageName(name)
    document.title = workspace === undefined ? name : `${name} · ${workspace}`
  })
}

/** Waits until the page drawn by the navigation is on screen (its data may still be loading). */
const afterPaint = (run: () => void) =>
  requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(run)))

/**
 * After every navigation to another page (not a filter or panel in the same one), moves focus to
 * the new page's heading, or its main area, and announces the page by name: a screen reader user
 * hears where they are, and Tab continues from the top of the new page. The first load keeps the
 * browser's own focus.
 */
export const followNavigation = () => {
  const router = useRouter()
  onMount(() => {
    const stop = router.subscribe("onResolved", (event) => {
      if (!event.pathChanged || event.fromLocation === undefined) return
      afterPaint(() => {
        const active = document.activeElement
        // Something on the new page took focus on its own (a dialog, a field): leave it there.
        // Focus still on the sidebar or palette link that started the navigation moves on.
        const started =
          active !== null &&
          active.closest("nav, [role='dialog']") !== null &&
          active.closest("#main") === null
        if (active !== null && active !== document.body && !started) return
        const target =
          document.querySelector<HTMLElement>("#main [data-route-focus]") ??
          document.getElementById("main")
        target?.focus({ preventScroll: true })
        announce(pageName())
      })
    })
    onCleanup(stop)
  })
}
