/** The graph's API (`GraphHttpApi`) and its handlers. */
import { graph } from "@audit/application/graph/queries"
import { linkUnlinkedMention, unlinkedMentions } from "@audit/application/docs/unlinked"
import type { GraphReads } from "@audit/application/graph/ports"
import { GraphHttpApi } from "@audit/contracts/graph/api"
import { mountedApi } from "../contract/handlers.ts"
import type { ServerServices } from "../services.ts"

/** What its handlers need: core's services and the graph's reads. */
export type GraphServices = ServerServices | GraphReads

export const graphApi = mountedApi<typeof GraphHttpApi, GraphServices>(GraphHttpApi, {
  graph: {
    get: ({ query }) => graph(query),
    unlinkedMentions: ({ params }) => unlinkedMentions(params.docId),
    linkMention: ({ params, payload }) =>
      linkUnlinkedMention.execute({ docId: params.docId, ...payload }),
  },
})
