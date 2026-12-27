/**
 * A query whose data is handed through as the cache holds it, for screens with long lists.
 *
 * Solid Query's `useQuery` writes every result into a Solid store, which walks the whole result
 * (`unwrap`) on each change, fetch status included: a list of thousands of rows then pays for
 * every row on every change, however small. `useQuerySignal` follows the query's observer with a
 * signal instead, so `data` is the cache's own object. A writer that keeps unchanged parts by
 * identity (a board column a move did not touch) lets the screen redraw only what changed. Small
 * reads keep `useQuery`.
 *
 * As with `useQuery`, reading `data` while the first result is on its way suspends the nearest
 * `Suspense`.
 *
 * `useTypedQuery` is the one for a query keyed by what someone types: it never suspends.
 */
import {
  type DefaultError,
  keepPreviousData,
  QueryObserver,
  type QueryKey,
  type QueryObserverOptions,
  type QueryObserverResult,
} from "@tanstack/query-core"
import { useQueryClient } from "@tanstack/solid-query"
import { createComputed, createMemo, createResource, createSignal, on, onCleanup } from "solid-js"

export interface QuerySignal<TData, TError = DefaultError> {
  /** The cache's data, the same object until the cache holds another. */
  readonly data: TData | undefined
  readonly error: TError | null
  readonly isError: boolean
  readonly isPending: boolean
  readonly isPlaceholderData: boolean
  readonly refetch: () => Promise<unknown>
}

export interface TypedQuery<TData> {
  /** The answer to what was typed, or to the text before it while that answer is on its way. */
  readonly data: TData | undefined
  readonly isError: boolean
  readonly isFetching: boolean
}

/** The observer's latest result as a signal. */
const follow = <TQueryFnData, TError, TData, TQueryKey extends QueryKey>(
  options: () => QueryObserverOptions<TQueryFnData, TError, TData, TQueryFnData, TQueryKey>,
) => {
  const queryClient = useQueryClient()
  const current = createMemo(() => {
    const defaulted = queryClient.defaultQueryOptions(options())
    // Fetching from the first read, not idle until the observer subscribes, as `useQuery` reads it.
    // oxlint-disable-next-line no-underscore-dangle -- query-core's own option for adapters
    defaulted._optimisticResults = "optimistic"
    return defaulted
  })
  const observer = new QueryObserver<TQueryFnData, TError, TData, TQueryFnData, TQueryKey>(
    queryClient,
    current(),
  )
  const [result, setResult] = createSignal<QueryObserverResult<TData, TError>>(
    observer.getOptimisticResult(current()),
  )
  createComputed(
    on(
      current,
      (next) => {
        observer.setOptions(next)
        setResult(observer.getOptimisticResult(next))
      },
      { defer: true },
    ),
  )
  onCleanup(observer.subscribe((next) => setResult(next)))
  return { result, observer }
}

/**
 * A query keyed by what someone types (a search, suggestions for a field): it never suspends, so
 * a `Suspense` above never swaps the field for its fallback while it is being typed in, which
 * would take its focus and send the next keys to the page's shortcuts. The last answer stays
 * until the next one is in. `useQuery` and `useQuerySignal` keyed by a text signal are refused
 * by the `audit/typed-query` lint rule.
 */
export const useTypedQuery = <
  TQueryFnData,
  TError = DefaultError,
  TData = TQueryFnData,
  TQueryKey extends QueryKey = QueryKey,
>(
  options: () => QueryObserverOptions<TQueryFnData, TError, TData, TQueryFnData, TQueryKey>,
): TypedQuery<TData> => {
  const { result } = follow(() => ({ placeholderData: keepPreviousData, ...options() }))
  return {
    get data() {
      return result().data
    },
    get isError() {
      return result().isError
    },
    get isFetching() {
      return result().isFetching
    },
  }
}

export const useQuerySignal = <
  TQueryFnData,
  TError = DefaultError,
  TData = TQueryFnData,
  TQueryKey extends QueryKey = QueryKey,
>(
  options: () => QueryObserverOptions<TQueryFnData, TError, TData, TQueryFnData, TQueryKey>,
): QuerySignal<TData, TError> => {
  const { result, observer } = follow(options)
  const data = createMemo(() => result().data)
  const waiting = () => result().isPending && result().isFetching
  let stop: (() => void) | undefined
  onCleanup(() => stop?.())
  // Read while nothing has come yet, so `Suspense` shows its fallback. The promise settles with
  // the result: a navigation (a Solid transition) waits for the promises it read to settle, and
  // one let go some other way (a source turning false) would hold the navigation forever.
  const [first, { refetch: suspend }] = createResource(() => {
    stop?.()
    if (!waiting()) return true
    const { promise, resolve } = Promise.withResolvers<true>()
    stop = observer.subscribe((next) => {
      if (next.isPending && next.isFetching) return
      stop?.()
      stop = undefined
      resolve(true)
    })
    return promise
  })
  createComputed(on(waiting, (now) => now && void suspend(), { defer: true }))
  return {
    get data() {
      first()
      return data()
    },
    get error() {
      return result().error
    },
    get isError() {
      return result().isError
    },
    get isPending() {
      return result().isPending
    },
    get isPlaceholderData() {
      return result().isPlaceholderData
    },
    refetch: () => observer.refetch(),
  }
}
