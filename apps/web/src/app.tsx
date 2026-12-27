import { KitProvider } from "@audit/kit/strings"
import { dismissToast, toast as showToast, Toaster } from "@audit/kit/toast"
import { isOnline, subscribeOnline } from "@audit/web-core/connection"
import { i18n } from "@audit/web-core/i18n"
import { linkTarget } from "@audit/web-core/links"
import { setToaster } from "@audit/web-core/toast"
import { onlineManager } from "@tanstack/query-core"
import { QueryClientProvider } from "@tanstack/solid-query"
import { RouterProvider } from "@tanstack/solid-router"
import { createSignal, onCleanup, onMount, Show } from "solid-js"
import { kitStrings } from "./kit-strings.ts"
import { useAnnouncement } from "./lib/reactive.ts"
import { queryClient, router } from "./router.tsx"

// Queries pause while the server cannot be reached and refetch when it answers again, which is
// web-core's idea of online (the browser's, and the server answering), not the browser's alone.
onlineManager.setEventListener((setOnline) => subscribeOnline(() => setOnline(isOnline())))

// Notices raised by web-core (a refused move, an offline page) show as the kit's toasts. A notice
// with an id replaces the one shown under it.
const shown = new Map<string, number>()
setToaster((notice) => {
  const previous = notice.id === undefined ? undefined : shown.get(notice.id)
  if (previous !== undefined) dismissToast(previous)
  const id = showToast({
    title: notice.title,
    description: notice.description,
    tone: notice.tone === "error" ? "danger" : notice.tone,
    action: notice.action,
    persistent: notice.duration === Number.POSITIVE_INFINITY,
    duration: notice.duration,
    onExpire: notice.onExpire,
  })
  if (notice.id !== undefined) shown.set(notice.id, id)
})

/**
 * Links anywhere in the app, the kit's included, are plain `<a href>`: a click on one that stays
 * in the app goes through the router instead of loading the page again. Modified clicks (new tab,
 * download) and links to the server's own paths keep the browser's handling.
 */
const followAppLinks = (event: MouseEvent) => {
  if (event.defaultPrevented || event.button !== 0) return
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
  const anchor = event.target instanceof Element ? event.target.closest("a") : null
  if (anchor === null || anchor.target !== "" || anchor.hasAttribute("download")) return
  const href = anchor.getAttribute("href")
  if (href === null) return
  const target = linkTarget(href)
  if (target?.kind !== "app") return
  event.preventDefault()
  void router.navigate({ href: target.path })
}

/** The polite live region every announcement goes through (`announce` in web-core). */
const Announcer = () => {
  const announcement = useAnnouncement()
  return (
    <div role="status" aria-live="polite" class="sr-only" data-announcer="">
      <Show when={announcement()} keyed>
        {(current) => <span>{current.text}</span>}
      </Show>
    </div>
  )
}

export const App = () => {
  // The kit reads its words once: a language change mounts the app again in the new language.
  const [locale, setLocale] = createSignal(i18n.locale)
  onMount(() => {
    const unsubscribe = i18n.on("change", () => setLocale(i18n.locale))
    document.addEventListener("click", followAppLinks)
    onCleanup(() => {
      unsubscribe()
      document.removeEventListener("click", followAppLinks)
    })
  })
  return (
    <QueryClientProvider client={queryClient}>
      <Show when={locale()} keyed>
        {(_locale) => (
          <KitProvider strings={kitStrings()}>
            <RouterProvider router={router} />
            <Toaster />
            <Announcer />
          </KitProvider>
        )}
      </Show>
    </QueryClientProvider>
  )
}
