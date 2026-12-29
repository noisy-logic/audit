import { queryOptions } from "../query.ts"
import type { QueryClient } from "@tanstack/query-core"
import {
  EMBEDS_MAX,
  type EmbedContent,
  type EmbedTarget,
  type EntityRef,
} from "@audit/domain/docs/schema"
import type { DocId, DocVersionId, EntityId, FolderId, ProjectId, UserId } from "@audit/domain/ids"
import { callApi } from "../api.ts"
import { LOADED_STALE_TIME } from "../queries.ts"

/** Keys for doc data. Realtime `DocChanged` events invalidate these by prefix (see `realtime.ts`). */
export const docKeys = {
  space: ["docs", "space"] as const,
  project: (projectId: ProjectId) => ["docs", "project", projectId] as const,
  doc: (docId: DocId) => ["doc", docId] as const,
  /** Not under `doc`: the live copy carries every edit, the saved text is needed only before it. */
  text: (docId: DocId) => ["doc-text", docId] as const,
  /** A folder with the caller's role and its path; realtime `FolderChanged` refreshes it. */
  folder: (folderId: FolderId) => ["folder", folderId] as const,
  /** Under `doc`, so the doc's change events refresh it too. */
  anchors: (docId: DocId) => ["doc", docId, "anchors"] as const,
  preview: (docId: DocId, anchor: string | null) => ["doc", docId, "preview", anchor] as const,
  versions: (docId: DocId) => ["doc-versions", docId] as const,
  version: (docId: DocId, versionId: DocVersionId) =>
    ["doc-versions", docId, "content", versionId] as const,
  comments: (docId: DocId) => ["doc-comments", docId] as const,
  backlinks: (entityId: EntityId) => ["backlinks", entityId] as const,
  entity: (entityId: EntityId) => ["entity-refs", entityId] as const,
  /** Under `doc`, so the target doc's change events (edits included) refresh the embed. */
  embed: (targetId: EntityId, anchor: string | null) =>
    ["doc", targetId, "embed", anchor ?? ""] as const,
}

/** Docs in the workspace space (no project). */
export const spaceTreeQuery = queryOptions({
  queryKey: docKeys.space,
  queryFn: () => callApi((api) => api.docs.spaceTree()),
})

/** Doc tree for a project, or the workspace space when `projectId` is null. */
export const docTreeQuery = (projectId: ProjectId | null) =>
  queryOptions({
    queryKey: projectId === null ? docKeys.space : docKeys.project(projectId),
    queryFn: () =>
      projectId === null
        ? callApi((api) => api.docs.spaceTree())
        : callApi((api) => api.docs.projectTree({ params: { projectId } })),
    // The loader's read is what the explorer shows; realtime events keep it current after.
    staleTime: LOADED_STALE_TIME,
  })

export const projectTreeQuery = (projectId: ProjectId) =>
  queryOptions({
    queryKey: docKeys.project(projectId),
    queryFn: () => callApi((api) => api.docs.projectTree({ params: { projectId } })),
  })

export const docQuery = (docId: DocId) =>
  queryOptions({
    queryKey: docKeys.doc(docId),
    queryFn: () => callApi((api) => api.docs.get({ params: { docId } })),
    retry: false,
    staleTime: LOADED_STALE_TIME,
    // Each part of the page reading the doc would otherwise ask again after a refusal.
    retryOnMount: false,
  })

/**
 * The doc's text as last saved, titles masked as in an export: the page draws it read-only until
 * the live copy has synced. Held in memory only, as the live copy is (`live-docs.ts`).
 */
export const docTextQuery = (docId: DocId) =>
  queryOptions({
    queryKey: docKeys.text(docId),
    queryFn: () => callApi((api) => api.docs.text({ params: { docId } })),
    retry: false,
    staleTime: LOADED_STALE_TIME,
    retryOnMount: false,
  })

/** A folder with the caller's role on it and the folders above it, for breadcrumbs and menus. */
export const folderQuery = (folderId: FolderId) =>
  queryOptions({
    queryKey: docKeys.folder(folderId),
    queryFn: () => callApi((api) => api.folders.get({ params: { folderId } })),
    retry: false,
    retryOnMount: false,
  })

export const versionsQuery = (docId: DocId) =>
  queryOptions({
    queryKey: docKeys.versions(docId),
    queryFn: () => callApi((api) => api.docs.versions({ params: { docId } })),
  })

export const versionQuery = (docId: DocId, versionId: DocVersionId) =>
  queryOptions({
    queryKey: docKeys.version(docId, versionId),
    queryFn: () => callApi((api) => api.docs.version({ params: { docId, versionId } })),
  })

export const commentsQuery = (docId: DocId) =>
  queryOptions({
    queryKey: docKeys.comments(docId),
    queryFn: () => callApi((api) => api.docs.comments({ params: { docId } })),
  })

/** The doc's headings and blocks with ids, for anchor autocomplete and live heading titles. */
export const anchorsQuery = (docId: DocId) =>
  queryOptions({
    queryKey: docKeys.anchors(docId),
    queryFn: () => callApi((api) => api.docs.anchors({ params: { docId } })),
    staleTime: 30_000,
  })

/** A link's hover preview: the doc's title and the linked section, as the caller may read it. */
export const docPreviewQuery = (docId: DocId, anchor: string | null) =>
  queryOptions({
    queryKey: docKeys.preview(docId, anchor),
    queryFn: () =>
      callApi((api) =>
        api.docs.preview({ params: { docId }, query: anchor === null ? {} : { anchor } }),
      ),
    staleTime: 30_000,
    retry: false,
  })

export const backlinksQuery = (entityId: EntityId) =>
  queryOptions({
    queryKey: docKeys.backlinks(entityId),
    queryFn: () => callApi((api) => api.entities.backlinks({ params: { entityId } })),
  })

/** Refreshes everything a doc edit or version change touches. */
export const invalidateDoc = (queryClient: QueryClient, docId: DocId) =>
  Promise.all([
    queryClient.invalidateQueries({ queryKey: ["docs"] }),
    queryClient.invalidateQueries({ queryKey: docKeys.doc(docId) }),
    queryClient.invalidateQueries({ queryKey: ["doc-versions", docId] }),
    queryClient.invalidateQueries({ queryKey: ["doc-comments", docId] }),
  ])

type PendingRef = {
  readonly resolve: (ref: EntityRef | null) => void
  readonly reject: (error: unknown) => void
}

/** Ids waiting for the next batch, each with the promise callbacks of its caller. */
const pendingRefs = new Map<string, PendingRef[]>()
let flushScheduled = false

const flushRefs = () => {
  flushScheduled = false
  const batch = [...pendingRefs.entries()]
  pendingRefs.clear()
  if (batch.length === 0) return
  const ids = batch.map(([id]) => id as EntityId)
  callApi((api) => api.entities.resolve({ payload: { ids } }))
    .then((found) => {
      for (const [id, waiters] of batch) {
        for (const waiter of waiters) waiter.resolve(found[id] ?? null)
      }
    })
    .catch((error: unknown) => {
      for (const [, waiters] of batch) for (const waiter of waiters) waiter.reject(error)
    })
}

/** One entity lookup, batched with the other lookups made in the same tick (max 200 per call). */
const resolveRef = (entityId: EntityId): Promise<EntityRef | null> => {
  const { promise, resolve, reject } = Promise.withResolvers<EntityRef | null>()
  const waiters = pendingRefs.get(entityId) ?? []
  waiters.push({ resolve, reject })
  pendingRefs.set(entityId, waiters)
  if (!flushScheduled) {
    flushScheduled = true
    setTimeout(flushRefs, 10)
  }
  return promise
}

/** A mention or link target. `null` when the server has no such entity. */
export const entityRefQuery = (entityId: EntityId) =>
  queryOptions({
    queryKey: docKeys.entity(entityId),
    queryFn: () => resolveRef(entityId),
    staleTime: 60_000,
  })

type PendingEmbed = {
  readonly target: EmbedTarget
  readonly resolve: (content: EmbedContent) => void
  readonly reject: (error: unknown) => void
}

/** Embeds waiting for the next batch: every embed a render mounts goes in one request. */
let pendingEmbeds: PendingEmbed[] = []

const flushEmbeds = () => {
  const batch = pendingEmbeds
  pendingEmbeds = []
  for (let start = 0; start < batch.length; start += EMBEDS_MAX) {
    const chunk = batch.slice(start, start + EMBEDS_MAX)
    const targets = chunk.map((pending) => pending.target)
    callApi((api) => api.entities.embeds({ payload: { targets } }))
      .then((found) => {
        chunk.forEach((pending, index) => {
          const content = found[index]
          if (content === undefined) pending.reject(new Error("embed missing from the answer"))
          else pending.resolve(content)
        })
      })
      .catch((error: unknown) => {
        for (const pending of chunk) pending.reject(error)
      })
  }
}

/** One embed's content, batched with the other embeds read in the same tick. */
const readEmbed = (target: EmbedTarget): Promise<EmbedContent> => {
  const { promise, resolve, reject } = Promise.withResolvers<EmbedContent>()
  if (pendingEmbeds.length === 0) setTimeout(flushEmbeds, 10)
  pendingEmbeds.push({ target, resolve, reject })
  return promise
}

/** What an embed shows the caller: a doc's section or block, a card, or `EmbedUnavailable`. */
export const embedQuery = (targetId: EntityId, anchor: string | null) =>
  queryOptions({
    queryKey: docKeys.embed(targetId, anchor),
    queryFn: () => readEmbed({ targetId, anchor }),
    staleTime: 30_000,
  })

/** A member's personal notes as an administrator lists them; the listing is recorded. */
export const adminMemberDocsQuery = (userId: UserId) =>
  queryOptions({
    queryKey: ["admin", "member-docs", userId] as const,
    queryFn: () => callApi((api) => api.docs.adminMemberDocs({ params: { userId } })),
  })

/** A member's personal note through the recorded administrator read. */
export const adminDocQuery = (docId: DocId) =>
  queryOptions({
    queryKey: ["admin", "doc", docId] as const,
    queryFn: () => callApi((api) => api.docs.adminRead({ params: { docId } })),
    // Each fetch is a recorded read: never again behind the reader's back.
    staleTime: Number.POSITIVE_INFINITY,
    refetchOnWindowFocus: false,
    retry: false,
  })
