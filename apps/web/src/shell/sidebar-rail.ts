import { createEffect, type Accessor } from "solid-js"
import { createRegistry } from "../lib/reactive.ts"

/** The parts of the page that ask for room now. */
const requests = createRegistry<symbol>()

/** Whether some part of the page asks the sidebar to make room (see `useSidebarRail`). */
export const railRequested = () => requests.items().length > 0

/**
 * While `when` holds, a part of the page asks for room (the board while a task is open beside it):
 * below 1280 px the sidebar shows its icon rail and comes back once it no longer holds. The
 * person's own setting is not changed.
 */
export const useSidebarRail = (when: Accessor<boolean>) => {
  createEffect(() => {
    if (when()) requests.add(Symbol())
  })
}
