/**
 * Docs persistence ports: `DocsStore` (writes, and the reads only commands need) and `DocsReads`
 * (the doc, folder, version and comment read models used by commands, queries and the collab
 * server).
 */
import type { Actor } from "@audit/domain/actor"
import type {
  AccessChange,
  DocAnchor,
  DocComment,
  DocProperties,
  FolderCrumb,
  VersionKind,
} from "@audit/domain/docs/schema"
import type { EntityType } from "@audit/domain/entity"
import type {
  CommentId,
  DocId,
  DocVersionId,
  EntityId,
  FolderId,
  ProjectId,
  UserId,
} from "@audit/domain/ids"
import type { ProjectStatus } from "@audit/domain/projects/schema"
import type { ResourceRole, WorkspaceRole } from "@audit/domain/roles"
import { Context, type Effect } from "effect"

/** A doc that may name another in its text: its stored JSON content. */
export interface MentionCandidateRow {
  readonly id: DocId
  readonly title: string
  readonly projectSlug: string | null
  readonly content: unknown
}

/** A live doc with its entity fields, as stored. */
export interface DocRow {
  readonly id: DocId
  /** The folder holding it, or its project or the space. */
  readonly parentId: EntityId
  readonly projectId: ProjectId | null
  readonly title: string
  readonly icon: string | null
  readonly position: string
  readonly restricted: boolean
  readonly reviewEveryDays: number | null
  readonly ownerUserId: UserId | null
  readonly verifiedAt: Date | null
  readonly lastEditedAt: Date | null
  readonly updatedAt: Date
  readonly version: number
  readonly createdAt: Date
  readonly createdBy: UserId | null
  readonly personalOwnerId: UserId | null
  readonly dailyDate: string | null
  readonly properties: DocProperties
  readonly aliases: ReadonlyArray<string>
}

/** A doc found by title or alias, with the titles of the folders it is in, outermost first. */
export interface TitledDocRow extends DocRow {
  readonly folders: ReadonlyArray<string>
}

/**
 * A live folder or file found by its name, placed as a doc would be: a file attached to a doc sits
 * where that doc does.
 */
export interface TitledPlaceRow {
  readonly id: EntityId
  readonly type: "folder" | "file"
  readonly title: string
  /** The folder holding it (a file's: the doc's), or its project or the space. */
  readonly parentId: EntityId
  readonly projectId: ProjectId | null
  /** The titles of the folders it is in, outermost first. */
  readonly folders: ReadonlyArray<string>
}

/** A live folder with its entity fields, as stored. */
export interface FolderRow {
  readonly id: FolderId
  /** The folder holding it, or its project or the space. */
  readonly parentId: EntityId
  readonly projectId: ProjectId | null
  readonly title: string
  readonly position: string
  readonly restricted: boolean
  readonly personalOwnerId: UserId | null
  readonly dailyFolder: boolean
  readonly createdBy: UserId | null
  readonly createdAt: Date
  readonly updatedAt: Date
  readonly version: number
}

/** A doc or folder inside a folder, at any depth. */
export interface TreeItemRow {
  readonly id: EntityId
  readonly type: "doc" | "folder"
  readonly parentId: EntityId
  readonly title: string
  readonly createdBy: UserId | null
}

/** One item of a sibling list: a doc or a folder, its title and its key. */
export interface SiblingRow {
  readonly id: EntityId
  readonly title: string
  readonly position: string
}

export interface NewFolder {
  readonly id: FolderId
  readonly position: string
  readonly personalOwnerId?: UserId | null
  readonly dailyFolder?: boolean
}

/** A doc's stored Yjs state and JSON content; both null when the doc has none (or no row). */
export interface DocState {
  readonly ydoc: Uint8Array | null
  readonly content: Record<string, unknown> | null
}

/** A version row with its JSON content. */
export interface VersionRow {
  readonly id: string
  readonly docId: string
  readonly version: number
  readonly label: string | null
  readonly kind: VersionKind
  readonly createdBy: string | null
  readonly createdAt: Date
  readonly content: unknown
}

/** A version's stored state, for restoring it. */
export interface VersionSnapshot {
  readonly docId: DocId
  readonly version: number
  readonly snapshot: Uint8Array
  readonly content: Record<string, unknown>
}

/** An entity row, live or soft-deleted, as doc placement and delete rules need it. */
export interface DocEntity {
  readonly type: EntityType
  readonly parentId: EntityId | null
  readonly projectId: ProjectId | null
  readonly createdBy: UserId | null
  readonly deletedAt: Date | null
}

export interface NewDoc {
  readonly id: DocId
  readonly projectId: ProjectId | null
  readonly position: string
  readonly icon?: string | null
  readonly ownerUserId?: UserId | null
  readonly ydoc?: Uint8Array | null
  readonly content?: Record<string, unknown> | null
  readonly contentText?: string
  readonly lastEditedBy?: UserId | null
  readonly lastEditedAt?: Date | null
  readonly personalOwnerId?: UserId | null
  readonly dailyDate?: string | null
  readonly properties?: DocProperties
  readonly aliases?: Array<string>
}

/** Where daily notes live: a person's private folder, or a project's shared one. */
export type DailyScope =
  | { readonly ownerId: UserId; readonly projectId?: undefined }
  | { readonly projectId: ProjectId; readonly ownerId?: undefined }

/** Columns of the `docs` row a command may change. */
export interface DocPatch {
  readonly projectId?: ProjectId | null
  readonly position?: string
  readonly icon?: string | null
  readonly ydoc?: Uint8Array | null
  readonly content?: Record<string, unknown> | null
  readonly contentText?: string
  readonly lastEditedBy?: UserId | null
  readonly lastEditedAt?: Date | null
  readonly reviewEveryDays?: number | null
  readonly ownerUserId?: UserId | null
  readonly verifiedAt?: Date | null
  readonly reviewNotifiedAt?: Date | null
  readonly properties?: DocProperties
  readonly aliases?: Array<string>
}

/** One principal of a doc or folder access grant. */
export type DocPrincipal =
  | {
      readonly principalType: "user" | "team"
      readonly principalId: string
      readonly principalRole: null
    }
  | {
      readonly principalType: "role"
      readonly principalId: null
      readonly principalRole: WorkspaceRole
    }

export interface DocAccessGrant {
  /** The doc or folder. */
  readonly resourceId: EntityId
  readonly principal: DocPrincipal
  readonly role: ResourceRole
  readonly grantedBy: UserId
}

/** A doc whose review is due and its owner. */
export interface ReviewDueDoc {
  readonly id: DocId
  readonly title: string
  readonly projectId: ProjectId | null
  readonly ownerUserId: UserId | null
  readonly reviewNotifiedAt: Date | null
}

export interface NewDocComment {
  readonly id: CommentId
  readonly docId: DocId
  readonly authorId: UserId
  readonly anchor: Record<string, unknown> | null
  readonly body: Record<string, unknown>
  readonly bodyText: string
  readonly parentCommentId: CommentId | null
  /** The assistant writing it for its author (`assistedBy`), or `null`. */
  readonly assistedBy: string | null
}

export interface DocCommentPatch {
  readonly body?: Record<string, unknown>
  readonly bodyText?: string
  readonly editedAt?: Date
  readonly resolvedAt?: Date | null
}

/** The doc and author a comment belongs to. */
export interface CommentTarget {
  readonly docId: DocId
  readonly authorId: UserId
}

export interface DocsStoreShape {
  /** The entity `id`, live or soft-deleted. */
  readonly findEntity: (id: EntityId) => Effect.Effect<DocEntity | undefined>
  readonly insertDoc: (doc: NewDoc) => Effect.Effect<void>
  readonly updateDoc: (docId: DocId, patch: DocPatch) => Effect.Effect<void>
  /** Sets the doc entity's search text and `updatedAt`, without bumping its version. */
  readonly updateSearchText: (docId: DocId, searchText: string, at: Date) => Effect.Effect<void>
  /**
   * Moves every entity below the doc or folder along `parent_id` (docs and folders inside,
   * comments, files and what hangs off them, soft-deleted ones included) into `projectId`, with
   * the doc rows of the docs.
   */
  readonly updateSubtreeProject: (id: EntityId, projectId: ProjectId | null) => Effect.Effect<void>
  /** Deletes the access row of `principal` on the doc or folder. */
  readonly deleteAccess: (resourceId: EntityId, principal: DocPrincipal) => Effect.Effect<void>
  readonly insertAccess: (grant: DocAccessGrant) => Effect.Effect<void>
  /** Copies every access row of `fromId` onto `toId`, granted by `grantedBy`. */
  readonly copyAccess: (fromId: EntityId, toId: EntityId, grantedBy: UserId) => Effect.Effect<void>
  readonly insertFolder: (folder: NewFolder) => Effect.Effect<void>
  readonly setFolderPosition: (folderId: FolderId, position: string) => Effect.Effect<void>
  /**
   * Copies the doc row of `fromId` (content, Yjs state, properties, aliases, icon) to the new doc
   * `toId` at `position`, edited by `editedBy` now; not its review, daily day or versions.
   */
  readonly copyDoc: (
    fromId: DocId,
    toId: DocId,
    position: string,
    editedBy: UserId,
  ) => Effect.Effect<void>
  /** Stores the state as the doc's next version (numbers are dense per doc). Returns its number. */
  readonly insertVersion: (
    docId: DocId,
    state: { readonly snapshot: Uint8Array; readonly content: Record<string, unknown> },
    kind: VersionKind,
    label: string | null,
    createdBy: UserId | null,
  ) => Effect.Effect<number>
  readonly findVersionSnapshot: (
    versionId: DocVersionId,
  ) => Effect.Effect<VersionSnapshot | undefined>
  /** Live docs whose stored Yjs state is larger than `thresholdBytes`. */
  readonly listCompactionCandidates: (thresholdBytes: number) => Effect.Effect<ReadonlyArray<DocId>>
  /** Replaces the Yjs state only while it still equals `expected`. True when replaced. */
  readonly replaceYdocIfUnchanged: (
    docId: DocId,
    expected: Uint8Array,
    replacement: Uint8Array,
  ) => Effect.Effect<boolean>
  /** Live owned docs due for review at `now` whose owner was not notified this interval. */
  readonly listReviewDue: (now: Date) => Effect.Effect<ReadonlyArray<ReviewDueDoc>>
  readonly markReviewNotified: (docId: DocId, at: Date) => Effect.Effect<void>
  /** The id of `commentId` when it is a comment on `docId` (live or not). */
  readonly findCommentOnDoc: (
    docId: DocId,
    commentId: CommentId,
  ) => Effect.Effect<CommentId | undefined>
  readonly insertComment: (comment: NewDocComment) => Effect.Effect<void>
  readonly updateComment: (commentId: CommentId, patch: DocCommentPatch) => Effect.Effect<void>
  readonly setProjectDailyNotes: (projectId: ProjectId, enabled: boolean) => Effect.Effect<void>
  readonly deleteAnchors: (docId: DocId, anchorIds: ReadonlyArray<string>) => Effect.Effect<void>
  /**
   * Holds the sibling lists under `parentIds` until the transaction ends, so placements in one list
   * run one at a time and never pick the same position. Must run inside a transaction, before the
   * entity rows it changes are locked; a doc or folder is placed under a parent only while holding
   * its lock.
   */
  readonly lockChildren: (parentIds: ReadonlyArray<EntityId>) => Effect.Effect<void>
  /** Inserts the anchors, or updates the kind, text and position of those the doc already has. */
  readonly upsertAnchors: (docId: DocId, anchors: ReadonlyArray<DocAnchor>) => Effect.Effect<void>
}

export class DocsStore extends Context.Service<DocsStore, DocsStoreShape>()(
  "@audit/application/DocsStore",
) {}

export interface DocsReadsShape {
  readonly findDoc: (docId: DocId) => Effect.Effect<DocRow | undefined>
  /** A live folder. */
  readonly findFolder: (folderId: FolderId) => Effect.Effect<FolderRow | undefined>
  /** A folder in the trash, with when it was deleted. */
  readonly findDeletedFolder: (
    folderId: FolderId,
  ) => Effect.Effect<(FolderRow & { readonly deletedAt: Date }) | undefined>
  /**
   * The docs and folders directly under `parentId`, soft-deleted ones included (a restore must
   * not collide with a key), in byte order of their keys.
   */
  readonly listSiblings: (parentId: EntityId) => Effect.Effect<ReadonlyArray<SiblingRow>>
  /** Live docs of a project `viewer` may see, by position. */
  readonly listProjectDocs: (
    viewer: Actor,
    projectId: ProjectId,
  ) => Effect.Effect<ReadonlyArray<DocRow>>
  /** Live workspace-space docs `viewer` may see, by position. */
  readonly listSpaceDocs: (viewer: Actor) => Effect.Effect<ReadonlyArray<DocRow>>
  /** Live folders of a project `viewer` may see, by position. */
  readonly listProjectFolders: (
    viewer: Actor,
    projectId: ProjectId,
  ) => Effect.Effect<ReadonlyArray<FolderRow>>
  /** Live workspace-space folders `viewer` may see, by position. */
  readonly listSpaceFolders: (viewer: Actor) => Effect.Effect<ReadonlyArray<FolderRow>>
  /** The live docs and folders inside `folderId` at any depth, parents before what they hold. */
  readonly listFolderContents: (folderId: FolderId) => Effect.Effect<ReadonlyArray<TreeItemRow>>
  /** The live docs inside `folderId` at any depth that `viewer` may see. */
  readonly listFolderDocs: (
    viewer: Actor,
    folderId: FolderId,
  ) => Effect.Effect<ReadonlyArray<DocRow>>
  /** The live folders inside `folderId` at any depth that `viewer` may see. */
  readonly listFolderFolders: (
    viewer: Actor,
    folderId: FolderId,
  ) => Effect.Effect<ReadonlyArray<FolderRow>>
  /** Whether `id` is `folderId` or sits inside it at any depth. */
  readonly isInFolder: (id: EntityId, folderId: FolderId) => Effect.Effect<boolean>
  /** The folders above `id`, outermost first, titled only where `viewer` may see them. */
  readonly folderPath: (viewer: Actor, id: EntityId) => Effect.Effect<ReadonlyArray<FolderCrumb>>
  /**
   * How many workspace members would start (`gain`) and stop (`lose`) seeing the doc or folder
   * `id` were it placed under `parentId`, everything else unchanged.
   */
  readonly accessChange: (id: EntityId, parentId: EntityId) => Effect.Effect<AccessChange>
  readonly findDocState: (docId: DocId) => Effect.Effect<DocState>
  /**
   * The doc's title, JSON content, properties and aliases, live or soft-deleted, and who answers
   * for its content: the person who last edited it, else its owner.
   */
  readonly findDocContent: (docId: DocId) => Effect.Effect<
    | {
        readonly title: string
        readonly content: unknown
        readonly properties: DocProperties
        readonly aliases: ReadonlyArray<string>
        readonly author: UserId | null
      }
    | undefined
  >
  /** A live doc's title and aliases. */
  readonly findDocNames: (
    docId: DocId,
  ) => Effect.Effect<
    { readonly title: string; readonly aliases: ReadonlyArray<string> } | undefined
  >
  /**
   * Live docs other than `docId` that `viewer` can see, with no reference to `docId`, whose text
   * holds one of `phrases` as whole words (full-text search, then a word-boundary check), best
   * ranked first, at most `limit`.
   */
  readonly listMentionCandidates: (
    viewer: Actor,
    docId: DocId,
    phrases: ReadonlyArray<string>,
    limit: number,
  ) => Effect.Effect<ReadonlyArray<MentionCandidateRow>>
  /** The status of the doc's project; null for a space doc, a missing project or doc. */
  readonly findDocProjectStatus: (docId: DocId) => Effect.Effect<ProjectStatus | null>
  /** Versions of a doc, newest first. */
  readonly listVersions: (docId: DocId) => Effect.Effect<ReadonlyArray<VersionRow>>
  readonly findVersion: (
    docId: DocId,
    versionId: DocVersionId,
  ) => Effect.Effect<VersionRow | undefined>
  readonly findVersionByNumber: (
    docId: DocId,
    version: number,
  ) => Effect.Effect<VersionRow | undefined>
  /** Live comments on a doc, oldest first. */
  readonly listCommentIds: (docId: DocId) => Effect.Effect<ReadonlyArray<CommentId>>
  /** One live comment with its entity version and timestamps. */
  readonly findComment: (commentId: CommentId) => Effect.Effect<DocComment | undefined>
  readonly findCommentTarget: (commentId: CommentId) => Effect.Effect<CommentTarget | undefined>
  /** The live "Daily notes" folder of the scope. */
  readonly findDailyFolder: (scope: DailyScope) => Effect.Effect<FolderRow | undefined>
  /** The live daily note of the scope for `date` (`YYYY-MM-DD`). */
  readonly findDailyNote: (scope: DailyScope, date: string) => Effect.Effect<DocRow | undefined>
  /** The live private docs of a person: their daily notes. */
  readonly listPersonalDocs: (ownerId: UserId) => Effect.Effect<ReadonlyArray<DocRow>>
  /** The live private folders of a person: their "Daily notes" folder. */
  readonly listPersonalFolders: (ownerId: UserId) => Effect.Effect<ReadonlyArray<FolderRow>>
  /** Whether the project keeps a shared daily note. */
  readonly projectDailyNotes: (projectId: ProjectId) => Effect.Effect<boolean>
  /** The person's time zone (`UTC` when unknown). */
  readonly findTimezone: (userId: UserId) => Effect.Effect<string>
  /** The doc's headings and blocks a link can point at, in doc order. */
  readonly listAnchors: (docId: DocId) => Effect.Effect<ReadonlyArray<DocAnchor>>
  /** Live docs `viewer` may see whose title or an alias is one of `titles`, ignoring case. */
  readonly listVisibleDocsTitled: (
    viewer: Actor,
    titles: ReadonlyArray<string>,
  ) => Effect.Effect<ReadonlyArray<TitledDocRow>>
  /**
   * Live folders, and live files of a live item, that `viewer` may see whose name is one of
   * `titles`, ignoring case.
   */
  readonly listVisiblePlacesTitled: (
    viewer: Actor,
    titles: ReadonlyArray<string>,
  ) => Effect.Effect<ReadonlyArray<TitledPlaceRow>>
}

export class DocsReads extends Context.Service<DocsReads, DocsReadsShape>()(
  "@audit/application/DocsReads",
) {}
