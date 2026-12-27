import {
  QueryClient,
  type InvalidateOptions,
  type InvalidateQueryFilters,
  type Query,
  type QueryKey,
} from "@tanstack/query-core"
import { errorKind, type ErrorKind } from "./errors.ts"
import { watchUnsentWrites } from "./writes.ts"

/**
 * Failures that asking again cannot fix: the item is gone, hidden from this person, the session
 * ended, or the server refused the request itself (a filter it does not accept).
 */
const FINAL: Partial<Record<ErrorKind, true>> = {
  notFound: true,
  forbidden: true,
  unauthorized: true,
  validation: true,
}

/**
 * Retries a failed query up to three times, but never one the server refused or could not find,
 * nor one whose request or answer did not fit its schema: that fails the same way every time.
 */
export const shouldRetry = (failureCount: number, error: unknown): boolean =>
  failureCount < 3 &&
  FINAL[errorKind(error)] !== true &&
  !(typeof error === "object" && error !== null && "_tag" in error && error._tag === "SchemaError")

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (typeof value !== "object" || value === null) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

const idOf = (value: unknown): string | undefined =>
  isPlainObject(value) && typeof value.id === "string" ? value.id : undefined

/** Every object with a string `id` in `value`, the first one for each id. */
const indexById = (value: unknown, index: Map<string, unknown>): Map<string, unknown> => {
  if (Array.isArray(value)) {
    for (const item of value) indexById(item, index)
  } else if (isPlainObject(value)) {
    const id = idOf(value)
    if (id !== undefined && !index.has(id)) index.set(id, value)
    for (const key in value) indexById(value[key], index)
  }
  return index
}

const share = (previous: unknown, next: unknown, byId: Map<string, unknown>): unknown => {
  if (previous === next) return previous
  if (previous instanceof Date && next instanceof Date) {
    return previous.getTime() === next.getTime() ? previous : next
  }
  if (Array.isArray(previous) && Array.isArray(next)) {
    let same = previous.length === next.length
    const shared = next.map((item: unknown, index) => {
      const kept = share(previous[index], item, byId)
      if (kept !== previous[index]) same = false
      return kept
    })
    return same ? previous : shared
  }
  if (!isPlainObject(next)) return next
  // A row compares with the row of the same id, wherever it was: a list that moved along (a
  // newer message pushing every page of a channel one message back) keeps its unchanged rows.
  const id = idOf(next)
  const base = id === undefined || idOf(previous) === id ? previous : (byId.get(id) ?? previous)
  if (!isPlainObject(base)) return next
  const keys = Object.keys(next)
  let same = keys.length === Object.keys(base).length
  const shared: Record<string, unknown> = {}
  for (const key of keys) {
    const kept = share(base[key], next[key], byId)
    if (kept !== base[key] || !(key in base)) same = false
    shared[key] = kept
  }
  return same ? base : shared
}

/**
 * Structural sharing that keeps whatever did not change: every part of `next` equal to the same
 * part of `previous` (a row: to the row of the same `id`) is replaced by the previous one, so a
 * refetch keeps the identity of unchanged rows and their memoized components skip rendering.
 * TanStack's default compares by position and treats a decoded `Date` as new every time, so every
 * message of a refetched channel (each has a `createdAt`, and the pages move along as messages
 * arrive) looked changed.
 */
export const shareStructure = (previous: unknown, next: unknown): unknown =>
  previous === undefined ? next : share(previous, next, indexById(previous, new Map()))

/**
 * TanStack restarts a running fetch on invalidation only when the query already has data. A change
 * that arrives during a query's first load would be lost: the answer read before the change stays,
 * and nothing asks again. Such a query is asked once more as soon as its first answer is in.
 */
class LiveQueryClient extends QueryClient {
  readonly #again = new WeakSet<Query>()

  override invalidateQueries<TKey extends QueryKey = QueryKey>(
    filters?: InvalidateQueryFilters<TKey>,
    options?: InvalidateOptions,
  ): Promise<void> {
    const loading = this.getQueryCache()
      .findAll(filters)
      .filter((query) => query.state.data === undefined && query.state.fetchStatus === "fetching")
    const done = super.invalidateQueries(filters, options)
    for (const query of loading) this.#askAgain(query)
    return done
  }

  #askAgain(query: Query) {
    if (this.#again.has(query)) return
    this.#again.add(query)
    const cache = this.getQueryCache()
    const stop = cache.subscribe((event) => {
      if (event.query !== query) return
      if (event.type !== "removed" && query.state.fetchStatus !== "idle") return
      stop()
      this.#again.delete(query)
      if (event.type === "removed" || query.state.data === undefined) return
      queueMicrotask(() => {
        void super.invalidateQueries({ queryKey: query.queryKey, exact: true })
      })
    })
  }
}

/**
 * The app's query client: a missing or forbidden item answers at once instead of after retries. A
 * change waiting for the connection counts as a write on its way: closing the page warns.
 */
export const createQueryClient = () => {
  const client = new LiveQueryClient({
    defaultOptions: {
      queries: {
        refetchOnWindowFocus: false,
        retry: shouldRetry,
        structuralSharing: shareStructure,
      },
    },
  })
  watchUnsentWrites(() =>
    client
      .getMutationCache()
      .getAll()
      .some((mutation) => mutation.state.isPaused),
  )
  return client
}
