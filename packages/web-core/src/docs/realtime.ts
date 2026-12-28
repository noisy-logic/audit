import type { QueryClient } from "@tanstack/query-core"
import type { DocTree } from "@audit/domain/docs/schema"
import type { DocChanged, FolderChanged } from "@audit/domain/events"
import type { EntityId } from "@audit/domain/ids"
import type { RealtimeFeature } from "../realtime/cache.ts"
import { editTrees } from "./explorer-mutations.ts"

/** Kinds that change nothing the explorer lists. */
const OUTSIDE_TREE: Partial<Record<(typeof DocChanged.Type)["kind"], true>> = {
  version_created: true,
  comment_created: true,
  comment_updated: true,
  comment_deleted: true,
}

/** Kinds that change a doc's text: only its modified time moves in the tree. */
const EDITS: Partial<Record<(typeof DocChanged.Type)["kind"], true>> = {
  edited: true,
  repaired: true,
  version_restored: true,
}

/** Whether some cached tree already holds `id` at `version` or later (the reader's own change). */
const treeHolds = (queryClient: QueryClient, id: string, version: number | null) =>
  version !== null &&
  queryClient
    .getQueriesData<DocTree>({ queryKey: ["docs"] })
    .some(([, tree]) =>
      [...(tree?.folders ?? []), ...(tree?.docs ?? [])].some(
        (node) => node.id === id && node.version >= version,
      ),
    )

/** Marks a doc edited now in the trees holding it, for the "Modified time" orders. */
const touch = (queryClient: QueryClient, id: string) => {
  const at = new Date()
  for (const [key, tree] of queryClient.getQueriesData<DocTree>({ queryKey: ["docs"] })) {
    const index = tree?.docs.findIndex((doc) => doc.id === id) ?? -1
    if (tree === undefined || index === -1) continue
    const doc = tree.docs[index]!
    queryClient.setQueryData(key, {
      ...tree,
      docs: tree.docs.with(index, { ...doc, updatedAt: at, lastEditedAt: at }),
    })
  }
}

/**
 * What a change does to the explorer's trees without asking the server when it can: a delete
 * leaves every tree, an edit moves the doc's modified time, a change the tree already shows (the
 * reader's own, answered by the server) is skipped; anything else fetches the trees again.
 */
const patchTrees = (
  queryClient: QueryClient,
  event: typeof DocChanged.Type | typeof FolderChanged.Type,
  id: string,
): void => {
  if (event.kind === "deleted") {
    editTrees(queryClient, { type: "delete", ids: [id as EntityId] })
    return
  }
  if (event._tag === "DocChanged" && OUTSIDE_TREE[event.kind] === true) return
  if (event._tag === "DocChanged" && EDITS[event.kind] === true) {
    touch(queryClient, id)
    return
  }
  if (event.kind !== "access_changed" && treeHolds(queryClient, id, event.version)) return
  void queryClient.invalidateQueries({ queryKey: ["docs"] })
}

/** Docs and folders, their versions and comments, and what links to them. */
export const docsRealtime: RealtimeFeature = {
  events: {
    DocChanged: {
      apply: (queryClient, event) => patchTrees(queryClient, event, event.docId),
      // A deleted doc's versions and comments are gone with it: asked again, they answer 404. The
      // doc itself is asked, for a pane that still shows it to learn it went.
      invalidate: (event) =>
        event.kind === "deleted"
          ? [["doc", event.docId], ["backlinks"], ["entity-refs"]]
          : [
              ["doc", event.docId],
              ["doc-versions", event.docId],
              ["doc-comments", event.docId],
              ["backlinks"],
              ["entity-refs"],
            ],
    },
    FolderChanged: {
      apply: (queryClient, event) => patchTrees(queryClient, event, event.folderId),
      invalidate: (event) => [["folder", event.folderId], ["entity-refs"]],
    },
  },
  liveKeys: [
    ["docs"],
    ["doc"],
    ["folder"],
    ["doc-versions"],
    ["doc-comments"],
    ["backlinks"],
    ["entity-refs"],
  ],
}
