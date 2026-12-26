import { createQueryClient } from "@audit/web-core/query-client"
import { discardPreloaded } from "@audit/web-core/preload"
import { createRouter } from "@tanstack/solid-router"
import { NotFoundPage, RouteError } from "./shell/route-states.tsx"
import { routeTree } from "./routeTree.gen.ts"

/** The app's one query cache: realtime events, the board and every page share it. */
export const queryClient = createQueryClient()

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
  scrollToTopSelectors: ["#main"],
})

// The boot script's answers serve the first page load only: what it did not use goes with it.
const stopDiscarding = router.subscribe("onResolved", () => {
  stopDiscarding()
  discardPreloaded()
})

declare module "@tanstack/solid-router" {
  interface Register {
    router: typeof router
  }
}
