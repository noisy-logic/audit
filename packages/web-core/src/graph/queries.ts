import { queryOptions } from "../query.ts"
import type { GraphQuery } from "@audit/domain/graph/schema"
import type { DocId } from "@audit/domain/ids"
import { callGraphApi } from "./api.ts"

export const graphKeys = {
  graph: (query: GraphQuery) => ["graph", query] as const,
  unlinked: (docId: DocId) => ["unlinked-mentions", docId] as const,
}

/** Drops empty filters, so equal filters share one cache entry. */
const compact = (query: GraphQuery): GraphQuery =>
  Object.fromEntries(
    Object.entries(query).filter(([, value]) => value !== undefined && value !== ""),
  ) as GraphQuery

/**
 * The graph the caller can see. Realtime events do not refresh it (a doc edit anywhere would
 * refetch a large graph); it refreshes on focus once a minute old.
 */
export const graphQuery = (query: GraphQuery) => {
  const params = compact(query)
  return queryOptions({
    queryKey: graphKeys.graph(params),
    queryFn: () => callGraphApi((api) => api.graph.get({ query: params })),
    staleTime: 60_000,
  })
}

export const unlinkedMentionsQuery = (docId: DocId) =>
  queryOptions({
    queryKey: graphKeys.unlinked(docId),
    queryFn: () => callGraphApi((api) => api.graph.unlinkedMentions({ params: { docId } })),
  })
