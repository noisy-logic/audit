/**
 * Shared doc and folder reads for commands and queries: one live doc or folder, their public node
 * shapes and sibling ordering.
 */
import type { DocNode, FolderNode } from "@audit/domain/docs/schema"
import { NotFound } from "@audit/domain/errors"
import type { DocId, EntityId, FolderId } from "@audit/domain/ids"
import { keyBetween } from "@audit/domain/ordering"
import { Effect } from "effect"
import { type DocRow, DocsReads, DocsStore, type FolderRow } from "./ports.ts"

/** Loads one live doc or fails with NotFound. */
export const loadDoc = (docId: DocId) =>
  Effect.gen(function* () {
    const reads = yield* DocsReads
    const row = yield* reads.findDoc(docId)
    if (row === undefined) return yield* new NotFound({ entity: "doc", id: docId })
    return row
  })

/** Loads one live folder or fails with NotFound. */
export const loadFolder = (folderId: FolderId) =>
  Effect.gen(function* () {
    const reads = yield* DocsReads
    const row = yield* reads.findFolder(folderId)
    if (row === undefined) return yield* new NotFound({ entity: "folder", id: folderId })
    return row
  })

/** The public node shape of a doc row. */
export const toNode = (row: DocRow): DocNode => ({
  id: row.id,
  parentId: row.parentId,
  projectId: row.projectId,
  title: row.title,
  icon: row.icon,
  position: row.position,
  restricted: row.restricted,
  reviewEveryDays: row.reviewEveryDays,
  ownerUserId: row.ownerUserId,
  verifiedAt: row.verifiedAt,
  lastEditedAt: row.lastEditedAt,
  updatedAt: row.updatedAt,
  createdAt: row.createdAt,
  version: row.version,
  createdBy: row.createdBy,
  dailyDate: row.dailyDate,
  personal: row.personalOwnerId !== null,
  properties: row.properties,
  aliases: row.aliases,
})

/** The public node shape of a folder row. */
export const toFolderNode = (row: FolderRow): FolderNode => ({
  id: row.id,
  parentId: row.parentId,
  projectId: row.projectId,
  title: row.title,
  position: row.position,
  restricted: row.restricted,
  personal: row.personalOwnerId !== null,
  daily: row.dailyFolder,
  createdBy: row.createdBy,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
  version: row.version,
})

/**
 * Fractional position for a doc or folder placed after `afterId` (a doc or folder) under
 * `parentId`. `afterId` omitted puts it last, `null` first. Docs and folders share one list. Takes
 * the parent's sibling lock (`DocsStore.lockChildren`) for the rest of the transaction, so a
 * concurrent placement waits and then sees this one.
 */
export const positionAmong = (parentId: EntityId, afterId: EntityId | null | undefined) =>
  Effect.gen(function* () {
    const store = yield* DocsStore
    const reads = yield* DocsReads
    yield* store.lockChildren([parentId])
    const siblings = yield* reads.listSiblings(parentId)
    const first = siblings[0]?.position ?? null
    const last = siblings.at(-1)?.position ?? null
    if (afterId === undefined) return keyBetween(last, null)
    if (afterId === null) return keyBetween(null, first)
    const index = siblings.findIndex((s) => s.id === afterId)
    if (index === -1) return keyBetween(last, null)
    const after = siblings[index]!.position
    // Siblings sharing `after`'s key (written before keys were compared byte by byte) are skipped.
    const next = siblings.slice(index + 1).find((s) => s.position !== after)
    return keyBetween(after, next?.position ?? null)
  })
