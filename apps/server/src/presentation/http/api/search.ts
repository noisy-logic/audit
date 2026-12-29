/** Handlers for the `search` API group. */
import * as searchQueries from "@audit/application/search/queries"
import { recordRecent } from "@audit/application/search/recent"
import { reindexStatus } from "@audit/application/search/reindex"
import { requestReindex } from "@audit/application/search/reindex"
import { searchComponents } from "@audit/application/components/commands"
import { Effect } from "effect"
import type { GroupHandlers } from "../contract/handlers.ts"
import type { ServerServices } from "../services.ts"

export const searchHandlers: GroupHandlers<"search", ServerServices> = {
  search: ({ query }) => searchQueries.search(query),
  quick: ({ query }) => searchQueries.quick(query),
  docs: ({ query }) => searchQueries.switchDocs(query),
  components: ({ query }) => searchComponents(query.q),
  reindex: () => requestReindex.execute({}),
  reindexStatus: () => reindexStatus,
  recordRecent: ({ payload }) =>
    recordRecent(payload).pipe(Effect.andThen(searchQueries.quick({}))),
}
