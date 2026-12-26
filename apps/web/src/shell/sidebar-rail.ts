import { createEffect, createSignal, onCleanup, type Accessor } from "solid-js"

/** How many parts of the page ask for room now. */
const [requests, setRequests] = createSignal(0)

/** Whether some part of the page asks the sidebar to make room (see `useSidebarRail`). */
export const railRequested = () => requests() > 0

/**
 * While `when` holds, a part of the page asks for room (the board while a task is open beside it):
 * below 1280 px the sidebar shows its icon rail and comes back once it no longer holds. The
 * person's own setting is not changed.
 */
export const useSidebarRail = (when: Accessor<boolean>) => {
  createEffect(() => {
    if (!when()) return
    setRequests((count) => count + 1)
    onCleanup(() => setRequests((count) => count - 1))
  })
}
