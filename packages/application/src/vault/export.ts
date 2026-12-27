/**
 * Vault export: a folder (a doc and the docs below it), a project or the whole workspace as an
 * Obsidian vault `.zip`, in portable or lossless mode. Only docs and files the requester can read
 * are included; a doc whose parent they cannot see sits at the top of the vault, so no hidden
 * title shows up as a folder name. Links between exported docs and to exported attachments point
 * inside the vault; the zip is streamed one entry at a time.
 */
import { CurrentActor } from "@audit/domain/actor"
import { type MarkdownMode, WORKSPACE_SPACE_ID } from "@audit/domain/docs/schema"
import { VAULT_MAX_EXPORT_BYTES } from "@audit/domain/docs/vault"
import { NotFound, ValidationError } from "@audit/domain/errors"
import type { DocId, EntityId, FileId, FolderId, ProjectId } from "@audit/domain/ids"
import { type FrontMatterValue, writeFrontMatter } from "@audit/editor/frontmatter"
import { childrenOf, isJsonNode, type JsonNode, stringAttr } from "@audit/editor/json"
import { extractAnchors, extractLinks } from "@audit/editor/links"
import { jsonToMarkdown, type LinkTarget } from "@audit/editor/markdown"
import { EMPTY_DOC } from "@audit/editor/ydoc"
import { Effect, Schema, Stream } from "effect"
import { Authz } from "../authz.ts"
import * as Command from "../command.ts"
import { liveLinkText } from "../docs/content.ts"
import { currentUser } from "../current-user.ts"
import { AUDIT_ID_KEY, AUDIT_TITLE_KEY, exportFrontMatter } from "../docs/front-matter.ts"
import { type DocRow, DocsReads, type FolderRow } from "../docs/ports.ts"
import { FileReads } from "../files/ports.ts"
import { ProjectReads } from "../projects/ports.ts"
import { HIDDEN_TITLE, maskRichText, ReferenceStore, resolveEntities } from "../references.ts"
import { BlobStore } from "../shared/blob-store.ts"
import { record } from "../trail.ts"
import { joinPath, uniqueName, vaultName } from "./paths.ts"
import { ZipArchive, type ZipFile } from "../shared/zip.ts"

/** Folder of the vault holding its attachments. */
const ATTACHMENTS = "attachments"

const MEGABYTE = 1024 * 1024

/** What a vault export is of: the folders and docs it holds and the name of its top folder. */
interface VaultScope {
  readonly name: string
  /** The projects whose trees it holds, each a folder named by its slug: the whole workspace. */
  readonly projects: ReadonlyArray<{ readonly id: string; readonly slug: string }>
  /** Every live folder in scope the requester can read. */
  readonly folders: ReadonlyArray<FolderRow>
  /** Every live doc in scope the requester can read. */
  readonly docs: ReadonlyArray<DocRow>
}

/**
 * The folders and docs a vault of `rootId` holds: what is inside a folder, one doc, a project's
 * tree (its top folder named by its slug), the space's tree, or (without `rootId`) the space and
 * every project the actor can see, each in a folder named by its slug. A root they cannot read is
 * not found.
 */
const vaultScope = (rootId: EntityId | undefined) =>
  Effect.gen(function* () {
    const authz = yield* Authz
    const reads = yield* DocsReads
    const actor = yield* CurrentActor
    if (rootId === undefined) {
      const projectReads = yield* ProjectReads
      const projectIds = yield* projectReads.listVisibleProjectIds(actor)
      const folders = [...(yield* reads.listSpaceFolders(actor))]
      const docs = [...(yield* reads.listSpaceDocs(actor))]
      for (const projectId of projectIds) {
        folders.push(...(yield* reads.listProjectFolders(actor, projectId)))
        docs.push(...(yield* reads.listProjectDocs(actor, projectId)))
      }
      const projects = projectIds.length === 0 ? [] : yield* projectReads.listProjects(projectIds)
      return {
        name: "Workspace",
        projects: projects.map((project) => ({ id: project.id, slug: project.slug })),
        folders,
        docs,
      } satisfies VaultScope
    }
    if (rootId === WORKSPACE_SPACE_ID) {
      return {
        name: "Space",
        projects: [],
        folders: yield* reads.listSpaceFolders(actor),
        docs: yield* reads.listSpaceDocs(actor),
      } satisfies VaultScope
    }
    if (!(yield* authz.can("entity.read", rootId))) {
      return yield* new NotFound({ entity: "entity", id: rootId })
    }
    const folder = yield* reads.findFolder(rootId as FolderId)
    if (folder !== undefined) {
      return {
        name: folder.title,
        projects: [],
        folders: yield* reads.listFolderFolders(actor, folder.id),
        docs: yield* reads.listFolderDocs(actor, folder.id),
      } satisfies VaultScope
    }
    const doc = yield* reads.findDoc(rootId as DocId)
    if (doc !== undefined) {
      return { name: doc.title, projects: [], folders: [], docs: [doc] } satisfies VaultScope
    }
    const ref = (yield* resolveEntities([rootId]))[rootId]
    if (ref?.type !== "project") return yield* new NotFound({ entity: "entity", id: rootId })
    const [project] = yield* (yield* ProjectReads).listProjects([rootId as ProjectId])
    return {
      name: project?.slug ?? "project",
      projects: [],
      folders: yield* reads.listProjectFolders(actor, rootId as ProjectId),
      docs: yield* reads.listProjectDocs(actor, rootId as ProjectId),
    } satisfies VaultScope
  })

/** A doc's place in the vault. */
interface Placed {
  readonly row: DocRow
  /** Its note, from the vault's top folder. */
  readonly path: string
  /** Its folder, from the top folder (`""` is the top folder). */
  readonly folder: string
}

/** File ids a doc shows or links to: images, attachment blocks, links and embeds to files. */
const fileIdsOf = (json: JsonNode): string[] => {
  const ids: string[] = []
  const walk = (node: JsonNode): void => {
    if (node.type === "image") {
      const match = /^\/files\/([0-9a-fA-F-]{36})$/.exec(stringAttr(node, "src"))
      if (match !== null) ids.push(match[1]!)
    } else if (node.type === "fileAttachment") ids.push(stringAttr(node, "fileId"))
    else if (
      (node.type === "wikilink" || node.type === "embed") &&
      stringAttr(node, "targetType") === "file"
    ) {
      const id = stringAttr(node, "targetId")
      if (id !== "") ids.push(id)
    }
    for (const child of childrenOf(node)) walk(child)
  }
  walk(json)
  return ids
}

/** The relative path from a note in `folder` to `path`, each segment URL-encoded. */
const relativeTo = (folder: string, path: string): string => {
  const up = folder === "" ? 0 : folder.split("/").length
  return [...Array.from({ length: up }, () => ".."), ...path.split("/")]
    .map((segment) => (segment === ".." ? segment : encodeURIComponent(segment)))
    .join("/")
}

/** A vault ready to stream: its file name, how many docs and files, and the entries. */
export interface PreparedVaultExport {
  readonly filename: string
  readonly docs: number
  readonly files: number
  readonly entries: ReadonlyArray<ZipFile>
}

/**
 * Builds the vault of `rootId` (see `vaultScope`) in `mode`: each folder a folder and each doc a
 * note in its folder, as the tree holds them, so importing it gives the same tree; front matter
 * with its aliases and properties (lossless adds `audit.id`, and `audit.title` when the file name
 * differs from the title), readable attachments under `attachments/`, and links rewritten to the
 * vault's paths. Fails before anything is streamed when the vault would pass
 * `VAULT_MAX_EXPORT_BYTES`.
 */
export const prepareVaultExport = (rootId: EntityId | undefined, mode: MarkdownMode) =>
  Effect.gen(function* () {
    const reads = yield* DocsReads
    const references = yield* ReferenceStore
    const files = yield* FileReads
    const blobs = yield* BlobStore
    const actor = yield* CurrentActor
    const scope = yield* vaultScope(rootId)
    const top = vaultName(scope.name)

    // The tree, as Obsidian holds it: each folder a folder (empty ones too), each doc a note in
    // its folder, in position order. What sits in a folder the requester cannot read goes to the
    // top. A folder and a note may share a name, as in Obsidian; two notes or two folders may not.
    // A project's folder comes first, so its slug is its name and nothing in the space takes it.
    type Item =
      | { readonly folder: FolderRow }
      | { readonly doc: DocRow }
      | { readonly project: { readonly id: string; readonly slug: string } }
    const inScope = new Set<string>([
      ...scope.projects.map((project) => project.id),
      ...scope.folders.map((folder) => folder.id),
    ])
    const inside = new Map<string, Item[]>()
    const topLevel: Item[] = scope.projects.map((project) => ({ project }))
    const add = (parentId: string, item: Item) => {
      if (!inScope.has(parentId)) topLevel.push(item)
      else inside.set(parentId, [...(inside.get(parentId) ?? []), item])
    }
    for (const folder of scope.folders) add(folder.parentId, { folder })
    for (const doc of scope.docs) add(doc.parentId, { doc })
    const rowOf = (item: Item) =>
      "folder" in item
        ? item.folder
        : "doc" in item
          ? item.doc
          : { id: item.project.id, position: "" }
    const byPosition = (a: Item, b: Item) => {
      const left = rowOf(a)
      const right = rowOf(b)
      return left.position < right.position
        ? -1
        : left.position > right.position
          ? 1
          : left.id < right.id
            ? -1
            : 1
    }
    const placed: Placed[] = []
    /** Each folder's path from the top folder, by id. */
    const folderPaths = new Map<string, string>()
    const lay = (items: ReadonlyArray<Item>, folder: string, taken: Set<string>): void => {
      for (const item of items.toSorted(byPosition)) {
        if ("project" in item) {
          const path = joinPath(folder, uniqueName(item.project.slug, "", taken))
          folderPaths.set(item.project.id, path)
          lay(inside.get(item.project.id) ?? [], path, new Set())
          continue
        }
        if ("folder" in item) {
          const path = joinPath(folder, uniqueName(vaultName(item.folder.title), "", taken))
          folderPaths.set(item.folder.id, path)
          lay(inside.get(item.folder.id) ?? [], path, new Set())
          continue
        }
        const name = uniqueName(vaultName(item.doc.title), ".md", taken)
        placed.push({ row: item.doc, path: joinPath(folder, name), folder })
      }
    }
    lay(topLevel, "", new Set([ATTACHMENTS]))

    // Content (links and mentions of targets hidden from the requester masked), and the files it
    // uses that the requester may read.
    const contents = new Map<string, JsonNode>()
    for (const doc of placed) {
      const row = yield* reads.findDocContent(doc.row.id)
      const json = isJsonNode(row?.content) ? row.content : EMPTY_DOC
      contents.set(doc.row.id, yield* maskRichText(json, HIDDEN_TITLE))
    }
    const wanted = [...new Set([...contents.values()].flatMap(fileIdsOf))]
    const readable =
      wanted.length === 0 ? [] : yield* references.filterVisible(actor, wanted as EntityId[])
    const attachments = new Map<
      string,
      { readonly name: string; readonly path: string; readonly blob: Blob }
    >()
    const attachmentNames = new Set<string>()
    for (const id of readable) {
      const file = yield* files.findDownload(id as FileId)
      const blob = file === undefined ? null : yield* blobs.get(file.storageKey).pipe(Effect.orDie)
      if (file === undefined || blob === null) continue
      const dot = file.name.lastIndexOf(".")
      const base = vaultName(dot > 0 ? file.name.slice(0, dot) : file.name)
      const extension = dot > 0 ? file.name.slice(dot).replaceAll(/[^.\p{L}\p{N}_-]/gu, "") : ""
      const name = uniqueName(base, extension, attachmentNames)
      attachments.set(id, { name, path: `${ATTACHMENTS}/${name}`, blob })
    }

    // Link paths: a note's real path in the vault, which Obsidian resolves wherever the link is
    // and which a project's docs share with their long names (`engineering/Guides/Onboarding`).
    const linkPath = new Map<string, string>()
    const headingText = new Map<string, ReadonlyMap<string, string>>()
    const linkedBlocks = new Map<string, Set<string>>()
    for (const doc of placed) {
      linkPath.set(doc.row.id, doc.path.replace(/\.md$/, ""))
      const json = contents.get(doc.row.id)!
      headingText.set(
        doc.row.id,
        new Map(
          extractAnchors(json)
            .filter((a) => a.kind === "heading")
            .map((a) => [a.anchorId, a.text]),
        ),
      )
      for (const link of extractLinks(json)) {
        if (link.anchor?.startsWith("^") !== true) continue
        const target = link.targetId ?? doc.row.id
        const set = linkedBlocks.get(target) ?? new Set<string>()
        set.add(link.anchor.slice(1))
        linkedBlocks.set(target, set)
      }
    }

    const encoder = new TextEncoder()
    const entries: ZipFile[] = [...folderPaths.values()].map((path) => ({
      path: `${top}/${path}/`,
      content: new Uint8Array(0),
      compress: false,
    }))
    let total = 0
    for (const doc of placed) {
      const own = contents.get(doc.row.id)!
      const rewrite = (node: JsonNode): JsonNode => {
        if (node.type === "image") {
          const match = /^\/files\/([0-9a-fA-F-]{36})$/.exec(stringAttr(node, "src"))
          const file = match === null ? undefined : attachments.get(match[1]!)
          return file === undefined
            ? node
            : { ...node, attrs: { ...node.attrs, src: relativeTo(doc.folder, file.path) } }
        }
        if (node.type === "fileAttachment") {
          const file = attachments.get(stringAttr(node, "fileId"))
          if (file === undefined) return node
          return {
            type: "embed",
            attrs: {
              targetType: "file",
              targetId: stringAttr(node, "fileId"),
              anchor: null,
              title: file.name,
            },
          }
        }
        if (node.type === "wikilink" || node.type === "embed") {
          const id = stringAttr(node, "targetId")
          const type = stringAttr(node, "targetType", "doc")
          if (type === "file") {
            const file = attachments.get(id)
            return file === undefined
              ? node
              : { ...node, attrs: { ...node.attrs, title: file.name } }
          }
          // Obsidian links no folder: a folder's link is its path in the vault written as a
          // folder's (`[[Guides/]]`), which the import reads back as that folder.
          if (type === "folder") {
            const path = folderPaths.get(id)
            return path === undefined ? node : { ...node, attrs: { ...node.attrs, title: path } }
          }
          const path = type === "doc" && id !== doc.row.id ? linkPath.get(id) : undefined
          if (path === undefined) return node
          const title = placed.find((other) => other.row.id === id)!.row.title
          const alias = node.attrs?.alias
          return {
            ...node,
            attrs: {
              ...node.attrs,
              title: path,
              // Portable links show the doc's title where its file name differs.
              ...(mode === "portable" &&
              node.type === "wikilink" &&
              (alias === null || alias === undefined || alias === "") &&
              path !== title
                ? { alias: title }
                : {}),
            },
          }
        }
        const kids = childrenOf(node)
        if (kids.length === 0) return node
        const mapped = kids.map(rewrite)
        return mapped.every((child, at) => child === kids[at]) ? node : { ...node, content: mapped }
      }
      const json = rewrite(own)
      const live = mode === "portable" ? yield* liveLinkText(own) : undefined
      const body = jsonToMarkdown(json, {
        mode,
        docId: doc.row.id,
        blockIds: linkedBlocks.get(doc.row.id) ?? new Set(),
        ...(live === undefined
          ? {}
          : {
              resolveTitle: (target: LinkTarget) =>
                target.targetId !== null &&
                (linkPath.has(target.targetId) ||
                  attachments.has(target.targetId) ||
                  (target.targetType === "folder" && folderPaths.has(target.targetId)))
                  ? undefined
                  : live.resolveTitle(target),
              resolveAnchor: (target: LinkTarget & { readonly anchor: string }) =>
                (target.targetId === null
                  ? undefined
                  : headingText.get(target.targetId)?.get(target.anchor)) ??
                live.resolveAnchor(target),
            }),
      })
      const file = doc.path.slice(doc.path.lastIndexOf("/") + 1).replace(/\.md$/, "")
      const extra: Record<string, FrontMatterValue> =
        mode === "lossless"
          ? {
              [AUDIT_ID_KEY]: doc.row.id,
              ...(file === doc.row.title ? {} : { [AUDIT_TITLE_KEY]: doc.row.title }),
            }
          : {}
      const content = encoder.encode(
        writeFrontMatter(yield* exportFrontMatter(doc.row, mode, extra), body),
      )
      total += content.length
      entries.push({ path: `${top}/${doc.path}`, content, compress: true })
    }
    for (const file of attachments.values()) {
      total += file.blob.size
      entries.push({ path: `${top}/${file.path}`, content: file.blob, compress: false })
    }
    if (total > VAULT_MAX_EXPORT_BYTES) {
      return yield* new ValidationError({
        message: `The vault is larger than the ${Math.round(VAULT_MAX_EXPORT_BYTES / MEGABYTE)} MB export limit`,
        field: "rootId",
      })
    }
    return {
      filename: `${top}.zip`,
      docs: placed.length,
      files: attachments.size,
      entries,
    } satisfies PreparedVaultExport
  })

/** Records a vault export on the trail; the route then streams `vaultZip`. */
export const exportVault = Command.make("vault.export", {
  input: Schema.Struct({
    rootId: Schema.NullOr(Schema.String),
    mode: Schema.Literals(["portable", "lossless"]),
    docs: Schema.Int,
    files: Schema.Int,
  }),
  output: Schema.Void,
  // The root was checked when the vault was prepared; only people export.
  authorize: () => Effect.asVoid(currentUser("vault.export")),
  run: (input) =>
    record({
      action: "vault.exported",
      entityId: input.rootId as EntityId | null,
      details: { mode: input.mode, docs: input.docs, files: input.files },
    }),
})

/** The prepared vault as a zip byte stream. */
export const vaultZip = (vault: PreparedVaultExport) =>
  Effect.gen(function* () {
    const archive = yield* ZipArchive
    return archive.write(Stream.fromIterable(vault.entries))
  })
