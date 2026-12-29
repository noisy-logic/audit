import { Schema } from "effect"
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema } from "effect/http-api"
import { RichDoc } from "@audit/domain/tasks/schema"
import { CommandErrors } from "../errors.ts"
import { Authentication } from "../http.ts"
import {
  CommentId,
  DocId,
  DocVersionId,
  EntityId,
  FolderId,
  ProjectId,
  UserId,
} from "@audit/domain/ids"
import {
  AdminDocRead,
  AdminPersonalDocListing,
  DailyNoteSetting,
  OpenDailyNoteInput,
  BacklinkGroup,
  CreateDocCommentInput,
  CreateDocInput,
  CreateFolderInput,
  CreateVersionInput,
  DeletedFolder,
  DeleteDocInput,
  DeleteFolderInput,
  DocAccessInput,
  DocAnchor,
  DocComment,
  DocPreview,
  DocPreviewQuery,
  DocDetail,
  DocNode,
  DocRevokeInput,
  DocTree,
  DuplicatedFolder,
  FolderDetail,
  FolderNode,
  DocVersion,
  DocVersionContent,
  EmbedContent,
  EntityRef,
  ImportedDoc,
  ImportMarkdownInput,
  MarkdownMode,
  MovedItem,
  MoveDocInput,
  MoveFolderInput,
  MoveItemsInput,
  RenameDocInput,
  RenameFolderInput,
  ReadEmbedsInput,
  ResolveDocLinkInput,
  ResolvedDocLink,
  ResolveEntitiesInput,
  SetDocIconInput,
  SetDocRestrictedInput,
  SetDocReviewInput,
  SetDocPropertiesInput,
  SetDocAliasesInput,
  SetFolderRestrictedInput,
  UpdateDocCommentInput,
  LinkMentionInput,
  UnlinkedMention,
} from "@audit/domain/docs/schema"
import { VaultImport, VaultImportId } from "@audit/domain/docs/vault"

const docParams = { params: { docId: DocId } }
const folderParams = { params: { folderId: FolderId } }
const projectParams = { params: { projectId: ProjectId } }
const versionParams = { params: { docId: DocId, versionId: DocVersionId } }
const commentParams = { params: { commentId: CommentId } }
const markdown = HttpApiSchema.asText({ contentType: "text/markdown; charset=utf-8" })
const html = HttpApiSchema.asText({ contentType: "text/html; charset=utf-8" })

/** Doc tree, doc content metadata, versions, doc comments, import/export. */
export const DocsApi = HttpApiGroup.make("docs")
  .add(
    /** The project's docs and folders the caller may see, in one answer. */
    HttpApiEndpoint.get("projectTree", "/api/projects/:projectId/docs", {
      ...projectParams,
      success: DocTree,
      error: CommandErrors,
    }),
  )
  .add(
    /** The workspace space's docs and folders the caller may see, in one answer. */
    HttpApiEndpoint.get("spaceTree", "/api/docs/space", {
      success: DocTree,
      error: CommandErrors,
    }),
  )
  .add(
    HttpApiEndpoint.get("get", "/api/docs/:docId", {
      ...docParams,
      success: DocDetail,
      error: CommandErrors,
    }),
  )
  .add(
    HttpApiEndpoint.post("create", "/api/docs", {
      payload: CreateDocInput,
      success: DocNode,
      error: CommandErrors,
    }),
  )
  .add(
    /** Creates a doc from Markdown; front matter it could not carry over is listed in `issues`. */
    HttpApiEndpoint.post("import", "/api/docs/import", {
      payload: ImportMarkdownInput,
      success: ImportedDoc,
      error: CommandErrors,
    }),
  )
  .add(
    /**
     * A vault import the caller started (`POST /api/vault/import`): its progress and, once done,
     * its report. Other people's imports are not found.
     */
    HttpApiEndpoint.get("vaultImport", "/api/vault/imports/:importId", {
      params: { importId: VaultImportId },
      success: VaultImport,
      error: CommandErrors,
    }),
  )
  .add(
    HttpApiEndpoint.post("rename", "/api/docs/:docId/rename", {
      ...docParams,
      payload: RenameDocInput,
      success: DocNode,
      error: CommandErrors,
    }),
  )
  .add(
    HttpApiEndpoint.post("setIcon", "/api/docs/:docId/icon", {
      ...docParams,
      payload: SetDocIconInput,
      success: DocNode,
      error: CommandErrors,
    }),
  )
  .add(
    HttpApiEndpoint.post("move", "/api/docs/:docId/move", {
      ...docParams,
      payload: MoveDocInput,
      success: DocNode,
      error: CommandErrors,
    }),
  )
  .add(
    /**
     * Moves several docs and folders into one folder, project or the space, in order, as one
     * change. A move that changes who can see an item answers `Conflict` with `accessChange`
     * until `acceptAccessChange` is sent.
     */
    HttpApiEndpoint.post("moveItems", "/api/docs/items/move", {
      payload: MoveItemsInput,
      success: Schema.Array(MovedItem),
      error: CommandErrors,
    }),
  )
  .add(
    HttpApiEndpoint.post("delete", "/api/docs/:docId/delete", {
      ...docParams,
      payload: DeleteDocInput,
      success: Schema.Void,
      error: CommandErrors,
    }),
  )
  .add(
    /** Brings a deleted doc back where it was: the undo of `delete`. */
    HttpApiEndpoint.post("restore", "/api/docs/:docId/restore", {
      ...docParams,
      success: DocNode,
      error: CommandErrors,
    }),
  )
  .add(
    HttpApiEndpoint.post("setRestricted", "/api/docs/:docId/restricted", {
      ...docParams,
      payload: SetDocRestrictedInput,
      success: DocNode,
      error: CommandErrors,
    }),
  )
  .add(
    HttpApiEndpoint.post("setReview", "/api/docs/:docId/review", {
      ...docParams,
      payload: SetDocReviewInput,
      success: DocNode,
      error: CommandErrors,
    }),
  )
  .add(
    HttpApiEndpoint.post("verify", "/api/docs/:docId/verify", {
      ...docParams,
      success: DocNode,
      error: CommandErrors,
    }),
  )
  .add(
    HttpApiEndpoint.post("grant", "/api/docs/:docId/access", {
      ...docParams,
      payload: DocAccessInput,
      success: Schema.Void,
      error: CommandErrors,
    }),
  )
  .add(
    HttpApiEndpoint.post("revoke", "/api/docs/:docId/access/revoke", {
      ...docParams,
      payload: DocRevokeInput,
      success: Schema.Void,
      error: CommandErrors,
    }),
  )
  .add(
    HttpApiEndpoint.get("versions", "/api/docs/:docId/versions", {
      ...docParams,
      success: Schema.Array(DocVersion),
      error: CommandErrors,
    }),
  )
  .add(
    HttpApiEndpoint.post("createVersion", "/api/docs/:docId/versions", {
      ...docParams,
      payload: CreateVersionInput,
      success: DocVersion,
      error: CommandErrors,
    }),
  )
  .add(
    HttpApiEndpoint.get("version", "/api/docs/:docId/versions/:versionId", {
      ...versionParams,
      success: DocVersionContent,
      error: CommandErrors,
    }),
  )
  .add(
    HttpApiEndpoint.post("restoreVersion", "/api/docs/:docId/versions/:versionId/restore", {
      ...versionParams,
      success: DocNode,
      error: CommandErrors,
    }),
  )
  .add(
    HttpApiEndpoint.get("comments", "/api/docs/:docId/comments", {
      ...docParams,
      success: Schema.Array(DocComment),
      error: CommandErrors,
    }),
  )
  .add(
    HttpApiEndpoint.post("createComment", "/api/docs/:docId/comments", {
      ...docParams,
      payload: CreateDocCommentInput,
      success: DocComment,
      error: CommandErrors,
    }),
  )
  .add(
    HttpApiEndpoint.patch("updateComment", "/api/doc-comments/:commentId", {
      ...commentParams,
      payload: UpdateDocCommentInput,
      success: DocComment,
      error: CommandErrors,
    }),
  )
  .add(
    HttpApiEndpoint.post("deleteComment", "/api/doc-comments/:commentId/delete", {
      ...commentParams,
      success: Schema.Void,
      error: CommandErrors,
    }),
  )
  .add(
    HttpApiEndpoint.post("setProperties", "/api/docs/:docId/properties", {
      ...docParams,
      payload: SetDocPropertiesInput,
      success: DocNode,
      error: CommandErrors,
    }),
  )
  .add(
    HttpApiEndpoint.post("openDaily", "/api/docs/daily", {
      payload: OpenDailyNoteInput,
      success: DocNode,
      error: CommandErrors,
    }),
  )
  .add(
    HttpApiEndpoint.get("adminRead", "/api/docs/:docId/admin-read", {
      ...docParams,
      success: AdminDocRead,
      error: CommandErrors,
    }),
  )
  .add(
    HttpApiEndpoint.get("adminMemberDocs", "/api/docs/admin/members/:userId/docs", {
      params: { userId: UserId },
      success: Schema.Array(AdminPersonalDocListing),
      error: CommandErrors,
    }),
  )
  .add(
    HttpApiEndpoint.get("dailySetting", "/api/projects/:projectId/daily-notes", {
      ...projectParams,
      success: DailyNoteSetting,
      error: CommandErrors,
    }),
  )
  .add(
    HttpApiEndpoint.post("setDailySetting", "/api/projects/:projectId/daily-notes", {
      ...projectParams,
      payload: DailyNoteSetting,
      success: DailyNoteSetting,
      error: CommandErrors,
    }),
  )
  .add(
    HttpApiEndpoint.get("exportMarkdown", "/api/docs/:docId/export/md", {
      ...docParams,
      /** `portable` (default) for other tools; `lossless` keeps every id for a re-import. */
      query: { mode: Schema.optional(MarkdownMode) },
      success: Schema.String.pipe(markdown),
      error: CommandErrors,
    }),
  )
  .add(
    HttpApiEndpoint.get("exportHtml", "/api/docs/:docId/export/html", {
      ...docParams,
      success: Schema.String.pipe(html),
      error: CommandErrors,
    }),
  )
  .add(
    /**
     * The doc's text as last saved, with the titles of links the caller may not see masked as in
     * an export: drawn read-only until the doc's live connection has synced.
     */
    HttpApiEndpoint.get("text", "/api/docs/:docId/text", {
      ...docParams,
      success: RichDoc,
      error: CommandErrors,
    }),
  )
  .add(
    /** The doc's headings and blocks a `[[Doc#Heading]]` or `[[Doc#^id]]` link can point at. */
    HttpApiEndpoint.get("anchors", "/api/docs/:docId/anchors", {
      ...docParams,
      success: Schema.Array(DocAnchor),
      error: CommandErrors,
    }),
  )
  .add(
    /** A link's hover preview: the doc's title and the linked section, read with the caller's access. */
    HttpApiEndpoint.get("preview", "/api/docs/:docId/preview", {
      ...docParams,
      query: DocPreviewQuery,
      success: DocPreview,
      error: CommandErrors,
    }),
  )
  .add(
    /** Replaces the doc's aliases: other names links and the quick switcher know it by. */
    HttpApiEndpoint.post("setAliases", "/api/docs/:docId/aliases", {
      ...docParams,
      payload: SetDocAliasesInput,
      success: DocNode,
      error: CommandErrors,
    }),
  )
  .add(
    /**
     * Create-on-click for an unresolved `[[Title]]` in the doc: links an existing doc with that
     * title, or creates one beside the doc, and resolves every such link the caller may edit.
     */
    HttpApiEndpoint.post("resolveLink", "/api/docs/:docId/links/resolve", {
      ...docParams,
      payload: ResolveDocLinkInput,
      success: ResolvedDocLink,
      error: CommandErrors,
    }),
  )
  .add(
    /** Docs naming this one (its title or an alias) in plain text without linking it. */
    HttpApiEndpoint.get("unlinkedMentions", "/api/docs/:docId/unlinked-mentions", {
      ...docParams,
      success: Schema.Array(UnlinkedMention),
      error: CommandErrors,
    }),
  )
  .add(
    /** Turns the source's first unlinked mention of the doc into a `[[wikilink]]`. */
    HttpApiEndpoint.post("linkMention", "/api/docs/:docId/unlinked-mentions/link", {
      ...docParams,
      payload: LinkMentionInput,
      success: DocNode,
      error: CommandErrors,
    }),
  )
  .middleware(Authentication)

/**
 * Folders of the docs explorer, as in Obsidian: what holds docs and folders, with restriction and
 * grants that flow down to what is inside.
 */
export const FoldersApi = HttpApiGroup.make("folders")
  .add(
    HttpApiEndpoint.post("create", "/api/folders", {
      payload: CreateFolderInput,
      success: FolderNode,
      error: CommandErrors,
    }),
  )
  .add(
    /** The folder with the caller's role and the folders above it, for breadcrumbs. */
    HttpApiEndpoint.get("get", "/api/folders/:folderId", {
      ...folderParams,
      success: FolderDetail,
      error: CommandErrors,
    }),
  )
  .add(
    HttpApiEndpoint.post("rename", "/api/folders/:folderId/rename", {
      ...folderParams,
      payload: RenameFolderInput,
      success: FolderNode,
      error: CommandErrors,
    }),
  )
  .add(
    /**
     * Moves the folder with what is inside. A folder never moves into itself; a move that changes
     * who can see it answers `Conflict` with `accessChange` until `acceptAccessChange` is sent.
     */
    HttpApiEndpoint.post("move", "/api/folders/:folderId/move", {
      ...folderParams,
      payload: MoveFolderInput,
      success: FolderNode,
      error: CommandErrors,
    }),
  )
  .add(
    /** Deletes the folder and everything inside it the caller can see, into the trash. */
    HttpApiEndpoint.post("delete", "/api/folders/:folderId/delete", {
      ...folderParams,
      payload: DeleteFolderInput,
      success: DeletedFolder,
      error: CommandErrors,
    }),
  )
  .add(
    /** Brings a deleted folder back with what was deleted with it. */
    HttpApiEndpoint.post("restore", "/api/folders/:folderId/restore", {
      ...folderParams,
      success: FolderNode,
      error: CommandErrors,
    }),
  )
  .add(
    /** Copies the folder and what the caller can see inside it, right after it. */
    HttpApiEndpoint.post("duplicate", "/api/folders/:folderId/duplicate", {
      ...folderParams,
      success: DuplicatedFolder,
      error: CommandErrors,
    }),
  )
  .add(
    HttpApiEndpoint.post("setRestricted", "/api/folders/:folderId/restricted", {
      ...folderParams,
      payload: SetFolderRestrictedInput,
      success: FolderNode,
      error: CommandErrors,
    }),
  )
  .add(
    HttpApiEndpoint.post("grant", "/api/folders/:folderId/access", {
      ...folderParams,
      payload: DocAccessInput,
      success: Schema.Void,
      error: CommandErrors,
    }),
  )
  .add(
    HttpApiEndpoint.post("revoke", "/api/folders/:folderId/access/revoke", {
      ...folderParams,
      payload: DocRevokeInput,
      success: Schema.Void,
      error: CommandErrors,
    }),
  )
  .middleware(Authentication)

/** Entity lookups shared by every rich-text chip and the backlinks panel. */
export const EntitiesApi = HttpApiGroup.make("entities")
  .add(
    HttpApiEndpoint.post("resolve", "/api/entities/resolve", {
      payload: ResolveEntitiesInput,
      success: Schema.Record(Schema.String, EntityRef),
      error: CommandErrors,
    }),
  )
  .add(
    /**
     * What each `![[…]]` embed shows the caller, in order: a doc's section or block, or a card.
     * Hidden, missing and deleted targets all answer `EmbedUnavailable`.
     */
    HttpApiEndpoint.post("embeds", "/api/entities/embeds", {
      payload: ReadEmbedsInput,
      success: Schema.Array(EmbedContent),
      error: CommandErrors,
    }),
  )
  .add(
    HttpApiEndpoint.get("backlinks", "/api/entities/:entityId/backlinks", {
      params: { entityId: EntityId },
      success: Schema.Array(BacklinkGroup),
      error: CommandErrors,
    }),
  )
  .middleware(Authentication)
