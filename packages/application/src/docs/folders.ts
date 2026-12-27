/**
 * Folders of the docs explorer, as in Obsidian: create, rename, move, delete with what is inside
 * (restorable from the trash), duplicate, restrict and share, and moving several docs and folders
 * at once. A folder is an item: its restriction and grants flow down to what it holds along the
 * access path. Reads live in `docs/queries.ts`.
 */
import { actorUserId, CurrentActor } from "@audit/domain/actor"
import {
  CreateFolderInput,
  DeletedFolder,
  DeleteFolderInput,
  DocAccessInput,
  DocRevokeInput,
  DuplicatedFolder,
  FolderNode,
  MovedItem,
  MoveFolderInput,
  MoveItemsInput,
  RenameFolderInput,
  SetFolderRestrictedInput,
} from "@audit/domain/docs/schema"
import { Forbidden, NotFound, ValidationError } from "@audit/domain/errors"
import type { DocChanged, FolderChanged } from "@audit/domain/events"
import { type DocId, type EntityId, FolderId, type ProjectId, type UserId } from "@audit/domain/ids"
import { minimumRole, type ResourceAction } from "@audit/domain/permissions"
import { roleAtLeast } from "@audit/domain/roles"
import { isJsonNode } from "@audit/editor/json"
import { jsonToSharedText } from "@audit/editor/text"
import { EMPTY_DOC } from "@audit/editor/ydoc"
import { Effect, Schema } from "effect"
import { Authz } from "../authz.ts"
import * as Command from "../command.ts"
import { currentUser } from "../current-user.ts"
import {
  checkVersion,
  createEntity,
  lockEntity,
  restoreTree,
  softDeleteTree,
  touchEntity,
} from "../entities.ts"
import { resolveGrantee, resolvePrincipal } from "../projects/commands.ts"
import { assertWritable } from "../projects/read.ts"
import { newId } from "../shared/ids.ts"
import { diff, emit, nothingChanged, record } from "../trail.ts"
import { moveDoc, requireAccessKept, scopeUnder } from "./commands.ts"
import { syncDocLinks } from "./links.ts"
import { DocsReads, DocsStore, type FolderRow, type TreeItemRow } from "./ports.ts"
import { loadFolder, positionAmong, toFolderNode } from "./read.ts"

type FolderChangeKind = (typeof FolderChanged.Type)["kind"]
type DocChangeKind = (typeof DocChanged.Type)["kind"]

const announce = (folder: FolderRow, kind: FolderChangeKind, userId: UserId, version: number) =>
  emit({
    _tag: "FolderChanged",
    kind,
    folderId: folder.id,
    entityId: folder.id,
    projectId: folder.projectId,
    actorId: userId,
    version,
  })

const announceDoc = (
  docId: DocId,
  projectId: ProjectId | null,
  kind: DocChangeKind,
  userId: UserId,
) =>
  emit({
    _tag: "DocChanged",
    kind,
    docId,
    entityId: docId,
    projectId,
    actorId: userId,
    version: null,
  })

/** Authorize a command on the folder named by `input.folderId`. */
const onFolder = (action: ResourceAction) => (input: { readonly folderId: FolderId }) =>
  Effect.gen(function* () {
    const authz = yield* Authz
    yield* authz.requireOn(action, input.folderId)
  })

/** Whether the actor may delete the item: as its creator (`*.delete_own`) or as a manager. */
const canDelete = (type: "doc" | "folder", id: EntityId, createdBy: UserId | null) =>
  Effect.gen(function* () {
    const authz = yield* Authz
    const userId = actorUserId(yield* CurrentActor)
    if (userId !== null && createdBy === userId && (yield* authz.can(`${type}.delete_own`, id))) {
      return true
    }
    return yield* authz.can(`${type}.delete`, id)
  })

/** The creator may delete their own folder as an editor (`folder.delete_own`); others need manager. */
const requireFolderDelete = (input: { readonly folderId: FolderId }) =>
  Effect.gen(function* () {
    const store = yield* DocsStore
    const authz = yield* Authz
    const row = yield* store.findEntity(input.folderId)
    if (yield* canDelete("folder", input.folderId, row?.createdBy ?? null)) return
    yield* authz.requireOn("folder.delete", input.folderId)
  })

/** Locks the folder's row, checks its version and that its project is writable. */
const lockFolder = (folderId: FolderId, version: number | undefined) =>
  Effect.gen(function* () {
    const lock = yield* lockEntity(folderId, "folder")
    const folder = yield* loadFolder(folderId)
    yield* checkVersion(lock, version, toFolderNode(folder))
    if (folder.projectId !== null) yield* assertWritable(folder.projectId)
    return folder
  })

/**
 * Creates a folder under `input.parentId` (a folder, a project or the space) with its trail entry
 * and event. The caller has checked `folder.create` on the parent.
 */
export const insertNewFolder = (input: typeof CreateFolderInput.Type) =>
  Effect.gen(function* () {
    const store = yield* DocsStore
    const userId = yield* currentUser("folder.create")
    const scope = yield* scopeUnder(input.parentId)
    const position = yield* positionAmong(input.parentId, input.afterId)
    const id = yield* newId<FolderId>()
    yield* createEntity({
      id,
      type: "folder",
      title: input.title,
      parentId: input.parentId,
      projectId: scope.projectId,
    })
    yield* store.insertFolder({ id, position })
    const folder = yield* loadFolder(id)
    yield* record({
      action: "folder.create",
      entityId: id,
      entityType: "folder",
      projectId: scope.projectId,
    })
    yield* announce(folder, "created", userId, folder.version)
    return toFolderNode(folder)
  })

export const createFolder = Command.make("folder.create", {
  input: CreateFolderInput,
  output: FolderNode,
  authorize: (input) =>
    Effect.gen(function* () {
      const authz = yield* Authz
      yield* authz.requireOn("folder.create", input.parentId)
    }),
  run: insertNewFolder,
})

export const renameFolder = Command.make("folder.rename", {
  input: Schema.Struct({ folderId: FolderId, ...RenameFolderInput.fields }),
  output: FolderNode,
  authorize: onFolder("folder.update"),
  run: (input) =>
    Effect.gen(function* () {
      const userId = yield* currentUser("folder.rename")
      const before = yield* lockFolder(input.folderId, input.version)
      const version = yield* touchEntity(input.folderId, { title: input.title })
      yield* record({
        action: "folder.rename",
        entityId: input.folderId,
        entityType: "folder",
        projectId: before.projectId,
        diff: diff({ title: before.title }, { title: input.title }, ["title"]),
      })
      yield* announce(before, "renamed", userId, version)
      return toFolderNode(yield* loadFolder(input.folderId))
    }),
})

export const moveFolder = Command.make("folder.move", {
  input: Schema.Struct({ folderId: FolderId, ...MoveFolderInput.fields }),
  output: FolderNode,
  authorize: (input) =>
    Effect.gen(function* () {
      const authz = yield* Authz
      yield* authz.requireOn("folder.move", input.folderId)
      yield* authz.requireOn("folder.create", input.parentId)
    }),
  run: (input) =>
    Effect.gen(function* () {
      const store = yield* DocsStore
      const reads = yield* DocsReads
      const userId = yield* currentUser("folder.move")
      // The target list's lock comes before the folder's row lock, as in every placement.
      yield* store.lockChildren([input.parentId])
      const before = yield* lockFolder(input.folderId, input.version)
      if (yield* reads.isInFolder(input.parentId, input.folderId)) {
        return yield* new ValidationError({
          message: "A folder cannot move into itself",
          field: "parentId",
        })
      }
      const scope = yield* scopeUnder(input.parentId)
      if (before.parentId !== input.parentId) {
        yield* requireAccessKept(input.folderId, input.parentId, input.acceptAccessChange)
      }
      const position = yield* positionAmong(input.parentId, input.afterId)
      const version = yield* touchEntity(input.folderId, {
        parentId: input.parentId,
        projectId: scope.projectId,
      })
      yield* store.setFolderPosition(input.folderId, position)
      yield* store.updateSubtreeProject(input.folderId, scope.projectId)
      const moved = yield* loadFolder(input.folderId)
      yield* record({
        action: "folder.move",
        entityId: input.folderId,
        entityType: "folder",
        projectId: scope.projectId,
        details: { from: before.parentId, to: input.parentId },
      })
      yield* announce(moved, "moved", userId, version)
      return toFolderNode(moved)
    }),
})

/**
 * Moves several docs and folders into one folder, project or the space, in the given order after
 * `afterId`, as one change: either every item moves or none does. Each move is a `doc.move` or a
 * `folder.move` with its own checks, trail row and event.
 */
export const moveItems = Command.make("doc.move_items", {
  input: MoveItemsInput,
  output: Schema.Array(MovedItem),
  authorize: () => Effect.void,
  run: (input) =>
    Effect.gen(function* () {
      const store = yield* DocsStore
      yield* store.lockChildren([input.parentId])
      const types = new Map<EntityId, "doc" | "folder">()
      for (const item of input.items) {
        const entity = yield* store.findEntity(item.id)
        if (entity?.deletedAt !== null || (entity.type !== "doc" && entity.type !== "folder")) {
          return yield* new NotFound({ entity: "entity", id: item.id })
        }
        types.set(item.id, entity.type as "doc" | "folder")
      }
      // Every row before the first move, in id order: two bulk moves of the same items in
      // different orders then wait for each other instead of deadlocking.
      for (const id of [...types.keys()].toSorted()) yield* lockEntity(id, types.get(id)!)
      const moved: Array<MovedItem> = []
      let afterId = input.afterId
      for (const item of input.items) {
        const placement = {
          parentId: input.parentId,
          ...(afterId === undefined ? {} : { afterId }),
          ...(item.version === undefined ? {} : { version: item.version }),
          ...(input.acceptAccessChange === undefined
            ? {}
            : { acceptAccessChange: input.acceptAccessChange }),
        }
        moved.push(
          types.get(item.id) === "doc"
            ? {
                type: "doc",
                doc: yield* moveDoc.execute({ docId: item.id as DocId, ...placement }),
              }
            : {
                type: "folder",
                folder: yield* moveFolder.execute({
                  folderId: item.id as FolderId,
                  ...placement,
                }),
              },
        )
        afterId = item.id
      }
      // Each move above recorded its own row; this command writes nothing else.
      yield* nothingChanged
      return moved
    }),
})

/** Where an item kept out of a deleted folder goes: its nearest ancestor that stays. */
const survivingParent = (
  item: TreeItemRow,
  removed: ReadonlyMap<EntityId, TreeItemRow>,
  folder: FolderRow,
): EntityId => {
  let parentId = item.parentId
  while (parentId !== folder.id) {
    const parent = removed.get(parentId)
    if (parent === undefined) return parentId
    parentId = parent.parentId
  }
  return folder.parentId
}

/**
 * Deletes a folder with everything inside it, as Obsidian does, into the trash: one timestamp on
 * every row, so `restoreFolder` brings exactly this back. Every item inside the actor can see goes
 * too, so they must be allowed to delete each one. Items they cannot see are kept, moved up to the
 * nearest ancestor that stays, so the delete neither destroys nor reveals them.
 */
export const deleteFolder = Command.make("folder.delete", {
  input: Schema.Struct({ folderId: FolderId, ...DeleteFolderInput.fields }),
  output: DeletedFolder,
  authorize: requireFolderDelete,
  run: (input) =>
    Effect.gen(function* () {
      const store = yield* DocsStore
      const reads = yield* DocsReads
      const authz = yield* Authz
      const userId = yield* currentUser("folder.delete")
      // Hidden items move up to the folder's parent list: its lock comes before any row lock.
      const placed = yield* reads.findFolder(input.folderId)
      if (placed !== undefined) yield* store.lockChildren([placed.parentId])
      const folder = yield* lockFolder(input.folderId, input.version)
      const removed = new Map<EntityId, TreeItemRow>()
      const kept: Array<TreeItemRow> = []
      for (const item of yield* reads.listFolderContents(input.folderId)) {
        if (!(yield* authz.can("entity.read", item.id))) {
          kept.push(item)
          continue
        }
        if (!(yield* canDelete(item.type, item.id, item.createdBy))) {
          return yield* new Forbidden({
            action: "folder.delete",
            message: "This folder holds items you cannot delete",
          })
        }
        removed.set(item.id, item)
      }
      for (const item of kept) {
        if (item.parentId !== folder.id && !removed.has(item.parentId)) continue
        const parentId = survivingParent(item, removed, folder)
        const position = yield* positionAmong(parentId, undefined)
        const version = yield* touchEntity(item.id, { parentId })
        if (item.type === "doc") yield* store.updateDoc(item.id as DocId, { position })
        else yield* store.setFolderPosition(item.id as FolderId, position)
        yield* record({
          action: `${item.type}.move`,
          entityId: item.id,
          entityType: item.type,
          projectId: folder.projectId,
          details: { from: item.parentId, to: parentId, reason: "parent_deleted" },
        })
        yield* item.type === "doc"
          ? announceDoc(item.id as DocId, folder.projectId, "moved", userId)
          : emit({
              _tag: "FolderChanged",
              kind: "moved",
              folderId: item.id as FolderId,
              entityId: item.id,
              projectId: folder.projectId,
              actorId: userId,
              version,
            })
      }
      yield* softDeleteTree(input.folderId, new Date())
      yield* record({
        action: "folder.delete",
        entityId: input.folderId,
        entityType: "folder",
        projectId: folder.projectId,
        details: { removed: removed.size },
      })
      yield* announce(folder, "deleted", userId, folder.version + 1)
      for (const item of removed.values()) {
        if (item.type === "doc") {
          yield* announceDoc(item.id as DocId, folder.projectId, "deleted", userId)
        }
      }
      return { folderId: input.folderId, removed: removed.size }
    }),
})

/**
 * Brings a deleted folder back from the trash with everything deleted with it, where it was. Its
 * place must still exist; the actor must have been allowed to delete it.
 */
export const restoreFolder = Command.make("folder.restore", {
  input: Schema.Struct({ folderId: FolderId }),
  output: FolderNode,
  authorize: (input) =>
    Effect.gen(function* () {
      const authz = yield* Authz
      const reads = yield* DocsReads
      const userId = actorUserId(yield* CurrentActor)
      const folder = yield* reads.findDeletedFolder(input.folderId)
      const role = userId === null ? null : yield* authz.roleOn(userId, input.folderId)
      if (folder === undefined || role === null) {
        return yield* new NotFound({ entity: "folder", id: input.folderId })
      }
      const own = folder.createdBy !== null && folder.createdBy === userId
      if (!roleAtLeast(role, minimumRole(own ? "folder.delete_own" : "folder.delete"))) {
        return yield* new Forbidden({
          action: "folder.restore",
          message: "Only the creator or a manager can restore this folder",
        })
      }
    }),
  run: (input) =>
    Effect.gen(function* () {
      const reads = yield* DocsReads
      const userId = yield* currentUser("folder.restore")
      const deleted = yield* reads.findDeletedFolder(input.folderId)
      if (deleted === undefined)
        return yield* new NotFound({ entity: "folder", id: input.folderId })
      const scope = yield* scopeUnder(deleted.parentId)
      yield* (yield* DocsStore).lockChildren([deleted.parentId])
      const restored = yield* restoreTree(input.folderId, deleted.deletedAt)
      const folder = yield* loadFolder(input.folderId)
      yield* record({
        action: "folder.restore",
        entityId: input.folderId,
        entityType: "folder",
        projectId: scope.projectId,
        details: { restored },
      })
      yield* announce(folder, "restored", userId, folder.version)
      for (const item of yield* reads.listFolderContents(input.folderId)) {
        if (item.type === "doc") {
          yield* announceDoc(item.id as DocId, folder.projectId, "restored", userId)
        }
      }
      return toFolderNode(folder)
    }),
})

/** "Title 1", "Title 2"…: the first copy name no sibling has (ignoring case), as Obsidian names copies. */
const copyTitle = (title: string, taken: ReadonlySet<string>) => {
  for (let n = 1; ; n++) {
    const candidate = `${title} ${n}`
    if (!taken.has(candidate.toLowerCase())) return candidate
  }
}

/**
 * Copies a folder and everything inside it the actor can see, right after it, with the same
 * restriction and grants on every copy so nobody sees more than they saw of the original. Docs
 * keep their text, properties and aliases; their links still point where they pointed.
 */
export const duplicateFolder = Command.make("folder.duplicate", {
  input: Schema.Struct({ folderId: FolderId }),
  output: DuplicatedFolder,
  authorize: (input) =>
    Effect.gen(function* () {
      const authz = yield* Authz
      yield* authz.requireOn("folder.read", input.folderId)
      const folder = yield* loadFolder(input.folderId)
      yield* authz.requireOn("folder.create", folder.parentId)
    }),
  run: (input) =>
    Effect.gen(function* () {
      const store = yield* DocsStore
      const reads = yield* DocsReads
      const authz = yield* Authz
      const userId = yield* currentUser("folder.duplicate")
      const source = yield* loadFolder(input.folderId)
      const scope = yield* scopeUnder(source.parentId)
      const position = yield* positionAmong(source.parentId, source.id)
      const siblings = yield* reads.listSiblings(source.parentId)
      const taken = new Set<string>(siblings.map((sibling) => sibling.title.toLowerCase()))
      const copyOf = new Map<EntityId, EntityId>()
      const copyFolder = (from: FolderRow, parentId: EntityId, title: string, at: string) =>
        Effect.gen(function* () {
          const id = yield* newId<FolderId>()
          yield* createEntity({
            id,
            type: "folder",
            title,
            parentId,
            projectId: scope.projectId,
            restricted: from.restricted,
          })
          yield* store.insertFolder({ id, position: at, personalOwnerId: from.personalOwnerId })
          yield* store.copyAccess(from.id, id, userId)
          copyOf.set(from.id, id)
          return id
        })
      const rootId = yield* copyFolder(
        source,
        source.parentId,
        copyTitle(source.title, taken),
        position,
      )
      let copied = 0
      for (const item of yield* reads.listFolderContents(input.folderId)) {
        const parentId = copyOf.get(item.parentId)
        if (parentId === undefined || !(yield* authz.can("entity.read", item.id))) continue
        const at = yield* positionAmong(parentId, undefined)
        if (item.type === "folder") {
          const from = yield* loadFolder(item.id as FolderId)
          yield* copyFolder(from, parentId, from.title, at)
        } else {
          const from = yield* reads.findDoc(item.id as DocId)
          if (from === undefined) continue
          const id = yield* newId<DocId>()
          const stored = (yield* reads.findDocContent(from.id))?.content
          const json = isJsonNode(stored) ? stored : EMPTY_DOC
          yield* createEntity({
            id,
            type: "doc",
            title: from.title,
            searchText: jsonToSharedText(json),
            parentId,
            projectId: scope.projectId,
            restricted: from.restricted,
          })
          yield* store.copyDoc(from.id, id, at, userId)
          yield* store.copyAccess(from.id, id, userId)
          // Its anchors, links and tags derive from the copied content.
          yield* syncDocLinks(id, json)
          yield* announceDoc(id, scope.projectId, "created", userId)
        }
        copied++
      }
      const folder = yield* loadFolder(rootId as FolderId)
      yield* record({
        action: "folder.duplicate",
        entityId: rootId,
        entityType: "folder",
        projectId: scope.projectId,
        details: { from: input.folderId, copied },
      })
      yield* announce(folder, "created", userId, folder.version)
      return { folder: toFolderNode(folder), copied }
    }),
})

export const setFolderRestricted = Command.make("folder.restrict", {
  input: Schema.Struct({ folderId: FolderId, ...SetFolderRestrictedInput.fields }),
  output: FolderNode,
  authorize: onFolder("folder.settings"),
  run: (input) =>
    Effect.gen(function* () {
      const userId = yield* currentUser("folder.restrict")
      const before = yield* lockFolder(input.folderId, input.version)
      const version = yield* touchEntity(input.folderId, { restricted: input.restricted })
      yield* record({
        action: "folder.restrict",
        entityId: input.folderId,
        entityType: "folder",
        projectId: before.projectId,
        diff: diff({ restricted: before.restricted }, { restricted: input.restricted }, [
          "restricted",
        ]),
      })
      yield* announce(before, "restricted", userId, version)
      return toFolderNode(yield* loadFolder(input.folderId))
    }),
})

export const grantFolderAccess = Command.make("folder.access.grant", {
  input: Schema.Struct({ folderId: FolderId, ...DocAccessInput.fields }),
  output: FolderNode,
  authorize: onFolder("folder.manage_access"),
  run: (input) =>
    Effect.gen(function* () {
      const store = yield* DocsStore
      const userId = yield* currentUser("folder.access.grant")
      const folder = yield* loadFolder(input.folderId)
      if (folder.projectId !== null) yield* assertWritable(folder.projectId)
      const principal = yield* resolveGrantee(input, folder.projectId)
      yield* store.deleteAccess(input.folderId, principal)
      yield* store.insertAccess({
        resourceId: input.folderId,
        principal,
        role: input.role,
        grantedBy: userId,
      })
      yield* record({
        action: "folder.access.grant",
        entityId: input.folderId,
        entityType: "folder",
        projectId: folder.projectId,
        details: {
          principalType: input.principalType,
          principalId: input.principalId,
          role: input.role,
        },
      })
      yield* announce(folder, "access_changed", userId, folder.version)
      return toFolderNode(folder)
    }),
})

export const revokeFolderAccess = Command.make("folder.access.revoke", {
  input: Schema.Struct({ folderId: FolderId, ...DocRevokeInput.fields }),
  output: FolderNode,
  authorize: onFolder("folder.manage_access"),
  run: (input) =>
    Effect.gen(function* () {
      const store = yield* DocsStore
      const userId = yield* currentUser("folder.access.revoke")
      const folder = yield* loadFolder(input.folderId)
      if (folder.projectId !== null) yield* assertWritable(folder.projectId)
      const principal = yield* resolvePrincipal(input)
      yield* store.deleteAccess(input.folderId, principal)
      yield* record({
        action: "folder.access.revoke",
        entityId: input.folderId,
        entityType: "folder",
        projectId: folder.projectId,
        details: { principalType: input.principalType, principalId: input.principalId },
      })
      yield* announce(folder, "access_changed", userId, folder.version)
      return toFolderNode(folder)
    }),
})
