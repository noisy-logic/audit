import type { EnabledComponent } from "@audit/domain/components/schema"
import { queryOptions, useQuery } from "@tanstack/react-query"
import { useSyncExternalStore } from "react"
import { callApi } from "../api.ts"

/** The enabled components (`GET /api/components`), reloaded when one is enabled or removed. */
export const componentsKey = ["components"] as const

/** The owner's list of installed and bundled components. */
export const adminComponentsKey = ["admin", "components"] as const

const NONE: ReadonlyArray<EnabledComponent> = []

/**
 * The components running on the server (`GET /api/components`), reloaded when one is enabled,
 * disabled, updated or removed. A failed list counts as none: components never stop the app.
 */
export const enabledComponentsQuery = queryOptions({
  queryKey: componentsKey,
  queryFn: () => callApi((api) => api.components.enabled()).catch(() => NONE),
  staleTime: 5 * 60_000,
})

export const useEnabledComponents = (): ReadonlyArray<EnabledComponent> =>
  useQuery(enabledComponentsQuery).data ?? NONE

/**
 * The same list for code outside React (the editor's plugins), kept by `ComponentBridge`.
 * `undefined` until the list first arrives.
 */
let current: ReadonlyArray<EnabledComponent> | undefined
const listeners = new Set<() => void>()

export const setKnownComponents = (components: ReadonlyArray<EnabledComponent>): void => {
  if (current === components) return
  current = components
  for (const listener of listeners) listener()
}

export const knownComponents = (): ReadonlyArray<EnabledComponent> => current ?? NONE

export const onKnownComponentsChange = (listener: () => void): (() => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export const useKnownComponents = (): ReadonlyArray<EnabledComponent> =>
  useSyncExternalStore(onKnownComponentsChange, knownComponents, knownComponents)
