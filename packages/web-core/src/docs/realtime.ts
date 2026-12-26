import type { RealtimeFeature } from "../realtime/cache.ts"

/** Docs, their versions and comments, and what links to them. */
export const docsRealtime: RealtimeFeature = {
  events: {
    DocChanged: {
      invalidate: (event) => [
        ["docs"],
        ["doc", event.docId],
        ["doc-versions", event.docId],
        ["doc-comments", event.docId],
        ["backlinks"],
        ["entity-refs"],
      ],
    },
  },
  liveKeys: [["docs"], ["doc"], ["doc-versions"], ["doc-comments"], ["backlinks"], ["entity-refs"]],
}
