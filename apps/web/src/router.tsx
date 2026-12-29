import { createQueryClient } from "@audit/web-core/query-client"
import { discardPreloaded, HELD_MS } from "@audit/web-core/preload"
import { createRouter } from "@tanstack/solid-router"
import { copyForStore } from "./lib/query-store.ts"
import { stayShown } from "./lib/stay-shown.tsx"
import { NotFoundPage, RouteError } from "./shell/route-states.tsx"
import { routeTree } from "./routeTree.gen.ts"

/** The app's one query cache: realtime events, the board and every page share it. */
export const queryClient = createQueryClient()
// Solid Query's own option, which query-core's types do not name: every `useQuery` store holds a
// copy of the cache's data (see query-store.ts).
const storeOptions = { reconcile: copyForStore }
const defaults = queryClient.getDefaultOptions()
queryClient.setDefaultOptions({ ...defaults, queries: { ...defaults.queries, ...storeOptions } })

export const router = createRouter({
  routeTree,
  context: { queryClient },
  // Hovering or focusing a link starts its page's code and data downloading.
  defaultPreload: "intent",
  // The query cache decides what is fresh; the router keeps no loader data of its own.
  defaultPreloadStaleTime: 0,
  // Another object is another page: it mounts anew (and claims focus, see page-title.ts) instead of
  // keeping the last object's state. A change of the search (a filter, a panel) keeps the page.
  defaultRemountDeps: ({ params }) => params,
  defaultErrorComponent: RouteError,
  defaultNotFoundComponent: NotFoundPage,
  scrollRestoration: true,
  scrollToTopSelectors: ["#main", "#page"],
})

// Every page, once drawn, stays while parts of it load.
for (const route of Object.values(router.routesById)) {
  const Page = route.options.component
  if (Page === undefined) continue
  // With what the router reads from it (`preload`, for a page whose code is its own chunk).
  route.options.component = Object.assign((props: object) => {
    stayShown()
    return <Page {...props} />
  }, Page)
}

// What the boot script started serves the first page load only: the answers it did not use go a
// moment after the route resolved (its parts ask for their own reads as they mount, the frame's
// once their code has loaded), or at once when the page writes or hears of a change
// (`preload.ts`); its outline of the frame (`index.html`) goes once the page has drawn over it.
const stopFirstLoad = router.subscribe("onResolved", () => {
  stopFirstLoad()
  setTimeout(discardPreloaded, HELD_MS)
  requestAnimationFrame(() => {
    document.getElementById("boot-shell")?.remove()
    document.getElementById("boot-auth")?.remove()
    document.documentElement.removeAttribute("data-boot-shell")
    document.documentElement.removeAttribute("data-boot-rail")
    document.documentElement.removeAttribute("data-boot-auth")
  })
})

declare module "@tanstack/solid-router" {
  interface Register {
    router: typeof router
  }
}
