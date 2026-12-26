import { useEffect, useSyncExternalStore } from "react"

/**
 * The page name a screen sets for the tab title when its breadcrumbs leave it out (an open doc,
 * whose name the breadcrumb gives to its tab instead). `undefined` falls back to the crumbs.
 */
let current: string | undefined
const listeners = new Set<() => void>()

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

const set = (next: string | undefined) => {
  if (next === current) return
  current = next
  for (const listener of listeners) listener()
}

/** Names the tab after `name` while the calling screen shows it. */
export const usePageTitle = (name: string | undefined): void => {
  useEffect(() => {
    set(name)
    return () => set(undefined)
  }, [name])
}

/** The name a screen set, for `RouteTitle`. */
export const usePageTitleOverride = (): string | undefined =>
  useSyncExternalStore(
    subscribe,
    () => current,
    () => undefined,
  )
