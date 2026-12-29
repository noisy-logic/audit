/**
 * What the component runtime needs from the app, handed over by the signed-in frame before the
 * runtime loads (`watch.ts`). Kept apart so the runtime never imports the router, whose route tree
 * imports the component routes.
 */
import type { QueryClient } from "@tanstack/query-core"
import type { Owner } from "solid-js"

export interface AppDeps {
  readonly queryClient: QueryClient
  readonly navigate: (path: string, options?: { readonly replace?: boolean }) => void
  /** The signed-in frame's owner: what the app draws for a component outside its places. */
  readonly owner: Owner | null
}

let deps: AppDeps | undefined

export const setAppDeps = (next: AppDeps): void => {
  deps = next
}

export const appDeps = (): AppDeps => {
  if (deps === undefined) throw new Error("The component runtime started before the app")
  return deps
}
