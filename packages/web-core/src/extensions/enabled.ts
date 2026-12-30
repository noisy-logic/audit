import { callApi } from "../api.ts"
import { queryOptions } from "../query.ts"

/** The enabled components (`GET /api/components`), reloaded when one is enabled or removed. */
export const componentsKey = ["components"] as const

/** The owner's list of installed and bundled components. */
export const adminComponentsKey = ["admin", "components"] as const

/**
 * The components running on the server (`GET /api/components`), reloaded when one is enabled,
 * disabled, updated or removed. A failed read is an error, never an empty list: offline it would
 * say every component was turned off. It is read again when the connection comes back.
 */
export const enabledComponentsQuery = queryOptions({
  queryKey: componentsKey,
  queryFn: () => callApi((api) => api.components.enabled()),
  staleTime: 5 * 60_000,
})
