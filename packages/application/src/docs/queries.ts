/**
 * Doc reads: project and space trees of docs and folders, one doc or folder with the caller's role
 * and the folders above it, versions and export. Single-item reads check `doc.read` or
 * `folder.read`; lists return only the docs and folders the caller may see.
 */
import type {
  AdminDocRead,
  AdminPersonalDocListing,
  DocDetail,
  DocTree,
  ExportFormat,
  FolderDetail,
  MarkdownMode,
} from "@audit/domain/docs/schema"
import { actorUserId, CurrentActor } from "@audit/domain/actor"
import { Forbidden, NotFound } from "@audit/domain/errors"
import type { DocId, DocVersionId, EntityId, FolderId, ProjectId, UserId } from "@audit/domain/ids"
import { RichDoc } from "@audit/domain/tasks/schema"
import { sliceSection } from "@audit/editor/section"
import { EMPTY_DOC } from "@audit/editor/ydoc"
import { Effect, Schema } from "effect"
import { Authz } from "../authz.ts"
import { maskRichFields, maskRichText } from "../references.ts"
import { writeTrail } from "../trail.ts"
import { docText as textContent, exportDoc as exportContent } from "./content.ts"
import { LiveDocuments } from "./live-documents.ts"
import { DocsReads } from "./ports.ts"
import { loadDoc, loadFolder, toFolderNode, toNode } from "./read.ts"
import { toVersion, toVersionContent } from "./versions.ts"

/** Live docs and folders of one project the caller may see, in tree order. */
export const projectTree = (projectId: ProjectId) =>
  Effect.gen(function* () {
    const reads = yield* DocsReads
    const actor = yield* CurrentActor
    // Two reads side by side: the tree costs one round trip, not two.
    const [folders, docs] = yield* Effect.all(
      [reads.listProjectFolders(actor, projectId), reads.listProjectDocs(actor, projectId)],
      { concurrency: 2 },
    )
    return { folders: folders.map(toFolderNode), docs: docs.map(toNode) } satisfies DocTree
  })

/** Live workspace-space docs and folders the caller may see, in tree order. */
export const spaceTree = () =>
  Effect.gen(function* () {
    const reads = yield* DocsReads
    const actor = yield* CurrentActor
    const [folders, docs] = yield* Effect.all(
      [reads.listSpaceFolders(actor), reads.listSpaceDocs(actor)],
      { concurrency: 2 },
    )
    return { folders: folders.map(toFolderNode), docs: docs.map(toNode) } satisfies DocTree
  })

/** One doc with the caller's role on it (null for the system and components). */
export const getDoc = (docId: DocId) =>
  Effect.gen(function* () {
    const authz = yield* Authz
    yield* authz.requireOn("doc.read", docId)
    const doc = yield* loadDoc(docId)
    const userId = actorUserId(yield* CurrentActor)
    if (userId === null) {
      return yield* new Forbidden({ action: "doc.read", message: "Only users have a doc role" })
    }
    const myRole = yield* authz.roleOn(userId, docId)
    if (myRole === null) return yield* new NotFound({ entity: "doc", id: docId })
    const path = yield* (yield* DocsReads).folderPath(yield* CurrentActor, docId)
    return { ...toNode(doc), myRole, path } satisfies DocDetail
  })

/** One folder with the caller's role on it and the folders above it, for breadcrumbs. */
export const getFolder = (folderId: FolderId) =>
  Effect.gen(function* () {
    const authz = yield* Authz
    yield* authz.requireOn("folder.read", folderId)
    const folder = yield* loadFolder(folderId)
    const userId = actorUserId(yield* CurrentActor)
    if (userId === null) {
      return yield* new Forbidden({
        action: "folder.read",
        message: "Only users have a folder role",
      })
    }
    const myRole = yield* authz.roleOn(userId, folderId)
    if (myRole === null) return yield* new NotFound({ entity: "folder", id: folderId })
    const path = yield* (yield* DocsReads).folderPath(yield* CurrentActor, folderId)
    return { ...toFolderNode(folder), myRole, path } satisfies FolderDetail
  })

/** Version history of a doc, newest first. */
export const listVersions = (docId: DocId) =>
  Effect.gen(function* () {
    const authz = yield* Authz
    yield* authz.requireOn("doc.read", docId)
    const reads = yield* DocsReads
    const rows = yield* reads.listVersions(docId)
    return rows.map(toVersion)
  })

/** One version of a doc, with its content for diffing. */
export const getVersion = (docId: DocId, versionId: DocVersionId) =>
  Effect.gen(function* () {
    const authz = yield* Authz
    yield* authz.requireOn("doc.read", docId)
    const reads = yield* DocsReads
    const row = yield* reads.findVersion(docId, versionId)
    if (row === undefined) {
      return yield* new NotFound({ entity: "doc_version", id: versionId })
    }
    return (yield* maskRichFields([toVersionContent(row)], ["content"]))[0]!
  })

/**
 * The doc's text as last saved, masked as an export is, for the page to draw read-only until the
 * doc's live connection has synced.
 */
export const docText = (docId: DocId) =>
  Effect.gen(function* () {
    const authz = yield* Authz
    yield* authz.requireOn("doc.read", docId)
    return yield* textContent(docId)
  })

/**
 * Exports a doc as Markdown (portable or lossless) or HTML, with what its editors just typed: the
 * live session stores it first instead of after the save delay.
 */
export const exportDoc = (docId: DocId, format: ExportFormat, mode?: MarkdownMode) =>
  Effect.gen(function* () {
    const authz = yield* Authz
    yield* authz.requireOn("doc.read", docId)
    yield* (yield* LiveDocuments).flush(docId)
    return yield* exportContent(docId, format, mode)
  })

/**
 * Admin path to a person's private doc (a daily note): owners and admins read it as Markdown, and
 * every read is recorded as `admin.read_private`. Other docs are read through the normal path, so
 * they answer NotFound here, the same as missing ones.
 */
export const adminReadDoc = (docId: DocId) =>
  Effect.gen(function* () {
    const authz = yield* Authz
    yield* authz.requireCapability("private.read")
    const reads = yield* DocsReads
    const row = yield* reads.findDoc(docId)
    if (row === undefined || row.personalOwnerId === null) {
      return yield* new NotFound({ entity: "doc", id: docId })
    }
    yield* writeTrail({
      action: "admin.read_private",
      entityId: docId,
      entityType: "doc",
      projectId: row.projectId,
      details: { docId, ownerId: row.personalOwnerId },
    })
    const exported = yield* exportContent(docId, "md")
    const stored = (yield* reads.findDocContent(docId))?.content
    const content = yield* maskRichText(Schema.is(RichDoc)(stored) ? stored : null)
    return { ...toNode(row), content, markdown: exported.body } satisfies AdminDocRead
  })

/**
 * A member's private docs (their daily notes), exactly what `adminReadDoc` opens, newest day first.
 * The listing is recorded, as it shows the days a person kept notes and their titles.
 */
export const adminMemberDocs = (userId: UserId) =>
  Effect.gen(function* () {
    const authz = yield* Authz
    yield* authz.requireCapability("private.read")
    yield* writeTrail({
      action: "admin.private_docs_listed",
      entityId: userId as EntityId,
      entityType: "user",
    })
    const reads = yield* DocsReads
    const rows = yield* reads.listPersonalDocs(userId)
    const listing: ReadonlyArray<AdminPersonalDocListing> = rows
      .map((row) => ({
        id: row.id,
        title: row.title,
        dailyDate: row.dailyDate,
        updatedAt: row.updatedAt,
      }))
      .toSorted(
        (a, b) =>
          (b.dailyDate ?? "").localeCompare(a.dailyDate ?? "") || a.title.localeCompare(b.title),
      )
    return listing
  })

/**
 * The doc's headings and blocks a link can point at, for anchor autocomplete and live heading
 * titles. A doc the caller may not read answers `NotFound`, like a missing one.
 */
/** Most top-level blocks a preview shows: the start of a doc, or of a long section. */
export const PREVIEW_BLOCKS = 8

/**
 * A link's hover preview: the doc's title and the section `anchor` names (a heading with the
 * blocks up to the next heading of its level or higher, or one block), or the start of the doc
 * without an anchor; at most `PREVIEW_BLOCKS` blocks. A doc the caller may not read answers
 * `NotFound`, like a missing one.
 */
export const previewDoc = (docId: DocId, anchor: string | null) =>
  Effect.gen(function* () {
    const authz = yield* Authz
    yield* authz.requireOn("doc.read", docId)
    const reads = yield* DocsReads
    const row = yield* reads.findDocContent(docId)
    if (row === undefined) return yield* new NotFound({ entity: "doc", id: docId })
    const section = yield* maskRichText(sliceSection(row.content ?? EMPTY_DOC, anchor))
    return {
      docId,
      title: row.title,
      content:
        section === null
          ? null
          : { type: "doc", content: (section.content ?? []).slice(0, PREVIEW_BLOCKS) },
    }
  })

export const listAnchors = (docId: DocId) =>
  Effect.gen(function* () {
    const authz = yield* Authz
    yield* authz.requireOn("doc.read", docId)
    const reads = yield* DocsReads
    return yield* reads.listAnchors(docId)
  })
