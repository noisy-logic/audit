/**
 * Query and infinite query options typed against `@tanstack/query-core` alone, so the key
 * factories and query functions serve every adapter (React Query, Solid Query) unchanged. Like the
 * adapters' own helpers they return their argument; the key carries the data type, so
 * `queryClient.getQueryData(options.queryKey)` is typed. Every query here has its own function
 * (never `skipToken`): a query that must wait says so with `enabled`.
 */
import type {
  DataTag,
  DefaultError,
  InfiniteData,
  InfiniteQueryObserverOptions,
  MutationOptions,
  QueryFunction,
  QueryKey,
  QueryObserverOptions,
} from "@tanstack/query-core"

export type QueryOptions<
  TQueryFnData,
  TError = DefaultError,
  TData = TQueryFnData,
  TQueryKey extends QueryKey = QueryKey,
> = Omit<QueryObserverOptions<TQueryFnData, TError, TData, TQueryFnData, TQueryKey>, "queryFn"> & {
  readonly queryFn: QueryFunction<TQueryFnData, TQueryKey>
}

export type InfiniteQueryOptions<
  TQueryFnData,
  TError = DefaultError,
  TData = InfiniteData<TQueryFnData>,
  TQueryKey extends QueryKey = QueryKey,
  TPageParam = unknown,
> = Omit<
  InfiniteQueryObserverOptions<TQueryFnData, TError, TData, TQueryKey, TPageParam>,
  "queryFn"
> & {
  readonly queryFn: QueryFunction<TQueryFnData, TQueryKey, TPageParam>
}

export const queryOptions = <
  TQueryFnData,
  TError = DefaultError,
  TData = TQueryFnData,
  TQueryKey extends QueryKey = QueryKey,
>(
  options: QueryOptions<TQueryFnData, TError, TData, TQueryKey>,
): QueryOptions<TQueryFnData, TError, TData, TQueryKey> & {
  readonly queryKey: DataTag<TQueryKey, TQueryFnData, TError>
} => options as typeof options & { readonly queryKey: DataTag<TQueryKey, TQueryFnData, TError> }

export const infiniteQueryOptions = <
  TQueryFnData,
  TError = DefaultError,
  TData = InfiniteData<TQueryFnData>,
  TQueryKey extends QueryKey = QueryKey,
  TPageParam = unknown,
>(
  options: InfiniteQueryOptions<TQueryFnData, TError, TData, TQueryKey, TPageParam>,
): InfiniteQueryOptions<TQueryFnData, TError, TData, TQueryKey, TPageParam> & {
  readonly queryKey: DataTag<TQueryKey, InfiniteData<TQueryFnData, TPageParam>, TError>
} =>
  options as typeof options & {
    readonly queryKey: DataTag<TQueryKey, InfiniteData<TQueryFnData, TPageParam>, TError>
  }

/** Mutation options typed against `@tanstack/query-core`, for every adapter's mutation hook. */
export const mutationOptions = <
  TData = unknown,
  TError = DefaultError,
  TVariables = void,
  TOnMutateResult = unknown,
>(
  options: MutationOptions<TData, TError, TVariables, TOnMutateResult>,
): MutationOptions<TData, TError, TVariables, TOnMutateResult> => options
