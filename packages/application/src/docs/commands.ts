/**
 * Doc writes: tree, settings, access grants, versions and import. Every write runs through
 * `Command.make`. Reads live in `docs/queries.ts`; doc comments in `docs/comments.ts`.
 */
import {
  CreateDocInput,
  CreateVersionInput,
  DeleteDocInput,
  DocAccessInput,
  DocNode,
  DocRevokeInput,
  DocVersion,
  ImportedDoc,
  ImportMarkdownInput,
  MoveDocInput,
  RenameDocInput,
  SetDocIconInput,
  SetDocRestrictedInput,
  SetDocReviewInput,
  SetDocPropertiesInput,
  DocProperties,
  SetDocAliasesInput,
} from "@audit/domain/docs/schema"
import { actorUserId, CurrentActor } from "@audit/domain/actor"
import { Conflict, Forbidden, NotFound, ValidationError } from "@audit/domain/errors"
import { minimumRole } from "@audit/domain/permissions"
import { roleAtLeast } from "@audit/domain/roles"
import {
  DocId,
  DocVersionId,
  type EntityId,
  type FolderId,
  type ProjectId,
  type UserId,
} from "@audit/domain/ids"
import type { ResourceAction } from "@audit/domain/permissions"
import { Effect, Schema } from "effect"
import { normalizeTag } from "@audit/domain/tags/schema"
import { isJsonNode } from "@audit/editor/json"
import { EMPTY_DOC } from "@audit/editor/ydoc"
import { syncDocTags, TAGS_PROPERTY } from "../tags/tags.ts"
import * as Command from "../command.ts"
import { askBefore } from "../components/hooks.ts"
import { Authz } from "../authz.ts"
import { currentUser } from "../current-user.ts"
import {
  checkVersion,
  createEntity,
  lockEntity,
  restoreTree,
  softDeleteTree,
  touchEntity,
} from "../entities.ts"
import type { EntityChanges } from "../entities.ts"
import { resolveGrantee, resolvePrincipal } from "../projects/commands.ts"
import { assertWritable } from "../projects/read.ts"
import { diff, emit, record } from "../trail.ts"
import { contentFingerprint, importMarkdown, replaceDocState, restoreVersion } from "./content.ts"
import { markdownDoc } from "../rich-text.ts"
import { loadDoc, loadFolder, positionAmong, toNode } from "./read.ts"
import { type DocPatch, DocsReads, DocsStore } from "./ports.ts"
import { snapshotDoc, toVersion } from "./versions.ts"
import { LiveDocuments } from "./live-documents.ts"
import type { DocChanged } from "@audit/domain/events"
import { newId } from "../shared/ids.ts"

type DocChangeKind = (typeof DocChanged.Type)["kind"]

/** Where a doc or folder placed under `parentId` lives: its project, null in the space. */
interface Scope {
  readonly projectId: ProjectId | null
}

/**
 * Resolves the parent of a doc or folder (a folder, a project or the space) and checks the new
 * placement is writable: the project of a doc or folder placed under `parentId`.
 */
export const scopeUnder = (parentId: EntityId) =>
  Effect.gen(function* () {
    const store = yield* DocsStore
    const entity = yield* store.findEntity(parentId)
    const parent = entity?.deletedAt === null ? entity : undefined
    if (parent?.type === "space") return { projectId: null } satisfies Scope
    if (parent?.type === "project") {
      const projectId = parentId as ProjectId
      yield* assertWritable(projectId)
      return { projectId } satisfies Scope
    }
    if (parent?.type === "folder") {
      const folder = yield* loadFolder(parentId as FolderId)
      if (folder.projectId !== null) yield* assertWritable(folder.projectId)
      return { projectId: folder.projectId } satisfies Scope
    }
    return yield* new ValidationError({
      message: "Docs and folders live in a folder, a project or the space",
      field: "parentId",
    })
  })

/**
 * Refuses, unless `accepted`, a move of the doc or folder `id` under `parentId` that changes who
 * can see it (and so what is inside it): a `Conflict` whose `current` is `{ accessChange }`.
 */
export const requireAccessKept = (
  id: EntityId,
  parentId: EntityId,
  accepted: boolean | undefined,
) =>
  Effect.gen(function* () {
    if (accepted === true) return
    const change = yield* (yield* DocsReads).accessChange(id, parentId)
    if (change.gain === 0 && change.lose === 0) return
    return yield* new Conflict({
      message: "This move changes who can see it",
      current: { accessChange: change },
    })
  })

/** Authorize a command on the doc named by `input.docId`. */
const onDoc = (action: ResourceAction) => (input: { readonly docId: DocId }) =>
  Effect.gen(function* () {
    const authz = yield* Authz
    yield* authz.requireOn(action, input.docId)
  })

/** Whether the actor may delete the doc: as its creator (`doc.delete_own`) or as a manager. */
const canDeleteDoc = (docId: DocId, createdBy: UserId | null) =>
  Effect.gen(function* () {
    const authz = yield* Authz
    const userId = actorUserId(yield* CurrentActor)
    if (userId !== null && createdBy === userId && (yield* authz.can("doc.delete_own", docId))) {
      return true
    }
    return yield* authz.can("doc.delete", docId)
  })

/** The creator may delete their own doc as an editor (`doc.delete_own`); others need manager. */
const requireDocDelete = (input: { readonly docId: DocId }) =>
  Effect.gen(function* () {
    const store = yield* DocsStore
    const authz = yield* Authz
    const row = yield* store.findEntity(input.docId)
    if (yield* canDeleteDoc(input.docId, row?.createdBy ?? null)) return
    yield* authz.requireOn("doc.delete", input.docId)
  })

/** The doc settings `changeDoc` writes, recorded as a before/after diff on the trail. */
const CHANGE_FIELDS = [
  "title",
  "icon",
  "restricted",
  "reviewEveryDays",
  "ownerUserId",
  "verifiedAt",
  "properties",
  "aliases",
] as const

/** Checks the version lock, applies entity and doc-row changes, records the trail and emits. */
const changeDoc = (args: {
  readonly docId: DocId
  readonly version?: number | undefined
  readonly action: string
  readonly kind: DocChangeKind
  readonly entity?: EntityChanges
  readonly patch?: DocPatch
}) =>
  Effect.gen(function* () {
    const store = yield* DocsStore
    const userId = yield* currentUser(args.action)
    const lock = yield* lockEntity(args.docId, "doc")
    yield* checkVersion(lock, args.version, { doc: args.docId })
    const before = yield* loadDoc(args.docId)
    if (before.projectId !== null) yield* assertWritable(before.projectId)
    const version = yield* touchEntity(args.docId, args.entity ?? {})
    if (args.patch !== undefined && Object.keys(args.patch).length > 0) {
      yield* store.updateDoc(args.docId, args.patch)
    }
    yield* record({
      action: args.action,
      entityId: args.docId,
      entityType: "doc",
      projectId: before.projectId,
      diff: diff<Record<string, unknown>>(
        { ...before },
        { ...args.entity, ...args.patch },
        CHANGE_FIELDS,
      ),
    })
    yield* emit({
      _tag: "DocChanged",
      kind: args.kind,
      docId: args.docId,
      entityId: args.docId,
      projectId: before.projectId,
      actorId: userId,
      version,
    })
    return toNode(yield* loadDoc(args.docId))
  })

/**
 * Creates a doc under `input.parentId` with its `doc.create` trail entry and event. The caller has
 * checked `doc.create` on the parent.
 */
export const insertNewDoc = (input: typeof CreateDocInput.Type) =>
  Effect.gen(function* () {
    const store = yield* DocsStore
    const userId = yield* currentUser("doc.create")
    const scope = yield* scopeUnder(input.parentId)
    const position = yield* positionAmong(input.parentId, input.afterId)
    const id = yield* newId<DocId>()
    yield* createEntity({
      id,
      type: "doc",
      title: input.title,
      parentId: input.parentId,
      projectId: scope.projectId,
    })
    yield* store.insertDoc({
      id,
      projectId: scope.projectId,
      position,
      icon: input.icon ?? null,
      ownerUserId: userId,
    })
    const doc = yield* loadDoc(id)
    yield* record({
      action: "doc.create",
      entityId: id,
      entityType: "doc",
      projectId: scope.projectId,
    })
    yield* emit({
      _tag: "DocChanged",
      kind: "created",
      docId: id,
      entityId: id,
      projectId: scope.projectId,
      actorId: userId,
      version: doc.version,
    })
    return toNode(doc)
  })

export const createDoc = Command.make("doc.create", {
  input: CreateDocInput,
  output: DocNode,
  authorize: (input) =>
    Effect.gen(function* () {
      const authz = yield* Authz
      yield* authz.requireOn("doc.create", input.parentId)
    }),
  hook: (input) =>
    Effect.map(
      askBefore("doc.beforeCreate", { parentId: input.parentId, title: input.title }),
      (answer) => ({ ...input, title: answer.title }),
    ),
  run: insertNewDoc,
})

export const importDoc = Command.make("doc.import", {
  input: ImportMarkdownInput,
  output: ImportedDoc,
  authorize: (input) =>
    Effect.gen(function* () {
      const authz = yield* Authz
      yield* authz.requireOn("doc.create", input.parentId)
    }),
  // An import without a title takes it from its content; hooks see a title only when given one.
  hook: (input) =>
    input.title === undefined
      ? Effect.succeed(input)
      : Effect.map(
          askBefore("doc.beforeCreate", { parentId: input.parentId, title: input.title }),
          (answer) => ({ ...input, title: answer.title }),
        ),
  prepare: (input) => markdownDoc(input.markdown, "markdown"),
  run: (input, json) =>
    Effect.gen(function* () {
      const userId = yield* currentUser("doc.import")
      const scope = yield* scopeUnder(input.parentId)
      const { id, issues } = yield* importMarkdown(input, json, userId)
      const doc = yield* loadDoc(id)
      yield* record({
        action: "doc.import",
        entityId: id,
        entityType: "doc",
        projectId: scope.projectId,
      })
      yield* emit({
        _tag: "DocChanged",
        kind: "created",
        docId: id,
        entityId: id,
        projectId: doc.projectId,
        actorId: userId,
        version: doc.version,
      })
      return { ...toNode(doc), issues }
    }),
})

export const renameDoc = Command.make("doc.rename", {
  input: Schema.Struct({ docId: DocId, ...RenameDocInput.fields }),
  output: DocNode,
  authorize: onDoc("doc.update"),
  hook: (input) =>
    Effect.map(
      askBefore("doc.beforeUpdate", { docId: input.docId, title: input.title }),
      (answer) => ({
        ...input,
        title: answer.title,
      }),
    ),
  run: (input) =>
    changeDoc({
      docId: input.docId,
      version: input.version,
      action: "doc.rename",
      kind: "renamed",
      entity: { title: input.title },
    }),
})

export const setDocIcon = Command.make("doc.icon", {
  input: Schema.Struct({ docId: DocId, ...SetDocIconInput.fields }),
  output: DocNode,
  authorize: onDoc("doc.update"),
  run: (input) =>
    changeDoc({
      docId: input.docId,
      version: input.version,
      action: "doc.icon",
      kind: "icon_changed",
      patch: { icon: input.icon },
    }),
})

export const moveDoc = Command.make("doc.move", {
  input: Schema.Struct({ docId: DocId, ...MoveDocInput.fields }),
  output: DocNode,
  authorize: (input) =>
    Effect.gen(function* () {
      const authz = yield* Authz
      yield* authz.requireOn("doc.move", input.docId)
      yield* authz.requireOn("doc.create", input.parentId)
    }),
  run: (input) =>
    Effect.gen(function* () {
      const store = yield* DocsStore
      const userId = yield* currentUser("doc.move")
      // The target list's lock comes before the doc's row lock, as in every placement.
      yield* store.lockChildren([input.parentId])
      const lock = yield* lockEntity(input.docId, "doc")
      yield* checkVersion(lock, input.version, { doc: input.docId })
      const before = yield* loadDoc(input.docId)
      if (before.projectId !== null) yield* assertWritable(before.projectId)
      const scope = yield* scopeUnder(input.parentId)
      if (before.parentId !== input.parentId) {
        yield* requireAccessKept(input.docId, input.parentId, input.acceptAccessChange)
      }
      const position = yield* positionAmong(input.parentId, input.afterId)
      const version = yield* touchEntity(input.docId, {
        parentId: input.parentId,
        projectId: scope.projectId,
      })
      yield* store.updateDoc(input.docId, { projectId: scope.projectId, position })
      yield* store.updateSubtreeProject(input.docId, scope.projectId)
      yield* record({
        action: "doc.move",
        entityId: input.docId,
        entityType: "doc",
        projectId: scope.projectId,
        details: { from: before.parentId, to: input.parentId },
      })
      yield* emit({
        _tag: "DocChanged",
        kind: "moved",
        docId: input.docId,
        entityId: input.docId,
        projectId: scope.projectId,
        actorId: userId,
        version,
      })
      return toNode(yield* loadDoc(input.docId))
    }),
})

export const deleteDoc = Command.make("doc.delete", {
  input: Schema.Struct({ docId: DocId, ...DeleteDocInput.fields }),
  output: Schema.Void,
  authorize: requireDocDelete,
  run: (input) =>
    Effect.gen(function* () {
      const userId = yield* currentUser("doc.delete")
      const lock = yield* lockEntity(input.docId, "doc")
      yield* checkVersion(lock, input.version, { doc: input.docId })
      const doc = yield* loadDoc(input.docId)
      if (doc.projectId !== null) yield* assertWritable(doc.projectId)
      // Its comments and attachments go with it.
      yield* softDeleteTree(input.docId, new Date())
      yield* record({
        action: "doc.delete",
        entityId: input.docId,
        entityType: "doc",
        projectId: doc.projectId,
      })
      yield* emit({
        _tag: "DocChanged",
        kind: "deleted",
        docId: input.docId,
        entityId: input.docId,
        projectId: doc.projectId,
        actorId: userId,
        version: lock.version + 1,
      })
    }),
})

/**
 * Brings a deleted doc back where it was, with the comments and attachments deleted with it: the
 * undo of `deleteDoc`. Its folder must still exist; the actor must have been allowed to delete it.
 */
export const restoreDoc = Command.make("doc.restore", {
  input: Schema.Struct({ docId: DocId }),
  output: DocNode,
  authorize: (input) =>
    Effect.gen(function* () {
      const authz = yield* Authz
      const store = yield* DocsStore
      const userId = actorUserId(yield* CurrentActor)
      const entity = yield* store.findEntity(input.docId)
      const role = userId === null ? null : yield* authz.roleOn(userId, input.docId)
      if (entity?.type !== "doc" || entity.deletedAt === null || role === null) {
        return yield* new NotFound({ entity: "doc", id: input.docId })
      }
      const own = entity.createdBy !== null && entity.createdBy === userId
      if (!roleAtLeast(role, minimumRole(own ? "doc.delete_own" : "doc.delete"))) {
        return yield* new Forbidden({
          action: "doc.restore",
          message: "Only the creator or a manager can restore this doc",
        })
      }
    }),
  run: (input) =>
    Effect.gen(function* () {
      const store = yield* DocsStore
      const userId = yield* currentUser("doc.restore")
      const entity = yield* store.findEntity(input.docId)
      if (entity === undefined || entity.deletedAt === null || entity.parentId === null) {
        return yield* new NotFound({ entity: "doc", id: input.docId })
      }
      yield* store.lockChildren([entity.parentId])
      const scope = yield* scopeUnder(entity.parentId)
      yield* restoreTree(input.docId, entity.deletedAt)
      const doc = yield* loadDoc(input.docId)
      yield* record({
        action: "doc.restore",
        entityId: input.docId,
        entityType: "doc",
        projectId: scope.projectId,
      })
      yield* emit({
        _tag: "DocChanged",
        kind: "restored",
        docId: input.docId,
        entityId: input.docId,
        projectId: scope.projectId,
        actorId: userId,
        version: doc.version,
      })
      return toNode(doc)
    }),
})

export const setDocRestricted = Command.make("doc.restrict", {
  input: Schema.Struct({ docId: DocId, ...SetDocRestrictedInput.fields }),
  output: DocNode,
  authorize: onDoc("doc.settings"),
  run: (input) =>
    changeDoc({
      docId: input.docId,
      version: input.version,
      action: "doc.restrict",
      kind: "restricted",
      entity: { restricted: input.restricted },
    }),
})

/**
 * Replaces a doc's typed properties. A link property must name an entity the caller may read, so
 * nobody can pin a hidden item's id (or learn it exists) through a property.
 */
export const setDocProperties = Command.make("doc.properties", {
  input: Schema.Struct({ docId: DocId, ...SetDocPropertiesInput.fields }),
  output: DocNode,
  authorize: onDoc("doc.update"),
  run: (input) =>
    Effect.gen(function* () {
      const authz = yield* Authz
      // Checked here too, not only at the HTTP boundary: every caller gets the same rules.
      if (!Schema.is(DocProperties)(input.properties)) {
        return yield* new ValidationError({
          message: "Properties must be typed values with valid names (at most 50)",
          field: "properties",
        })
      }
      for (const [key, property] of Object.entries(input.properties)) {
        if (property.type === "link" && !(yield* authz.couldRead(property.value))) {
          return yield* new ValidationError({
            message: "The linked item does not exist",
            field: `properties.${key}`,
          })
        }
      }
      // The `tags` property is the doc's tag field: a list of tag paths, stored as typed tags.
      const tagsProperty = input.properties[TAGS_PROPERTY]
      let properties = input.properties
      if (tagsProperty !== undefined) {
        const paths = tagsProperty.type === "list" ? tagsProperty.value.map(normalizeTag) : [null]
        if (paths.some((path) => path === null)) {
          return yield* new ValidationError({
            message: "Tags must be a list of tag paths like area/sub-tag",
            field: `properties.${TAGS_PROPERTY}`,
          })
        }
        properties = {
          ...properties,
          [TAGS_PROPERTY]: { type: "list", value: [...new Set(paths as string[])] },
        }
      }
      const node = yield* changeDoc({
        docId: input.docId,
        version: input.version,
        action: "doc.properties",
        kind: "properties_changed",
        patch: { properties },
      })
      const stored = yield* (yield* DocsReads).findDocContent(input.docId)
      yield* syncDocTags(input.docId, isJsonNode(stored?.content) ? stored.content : EMPTY_DOC)
      return node
    }),
})

/**
 * Replaces a doc's aliases, the other names `[[links]]`, link resolution and the quick switcher
 * know it by. Trimmed and non-empty like a title, no two equal ignoring case, none equal to the
 * title.
 */
export const setDocAliases = Command.make("doc.aliases", {
  input: Schema.Struct({ docId: DocId, ...SetDocAliasesInput.fields }),
  output: DocNode,
  authorize: onDoc("doc.update"),
  run: (input) =>
    Effect.gen(function* () {
      if (!Schema.is(SetDocAliasesInput.fields.aliases)(input.aliases)) {
        return yield* new ValidationError({
          message: "Aliases must be valid titles (at most 20)",
          field: "aliases",
        })
      }
      const doc = yield* loadDoc(input.docId)
      const seen = new Set<string>([doc.title.toLowerCase()])
      for (const alias of input.aliases) {
        if (seen.has(alias.toLowerCase())) {
          return yield* new ValidationError({
            message:
              alias.toLowerCase() === doc.title.toLowerCase()
                ? "An alias cannot be the doc's title"
                : "Each alias must be different",
            field: "aliases",
          })
        }
        seen.add(alias.toLowerCase())
      }
      return yield* changeDoc({
        docId: input.docId,
        version: input.version,
        action: "doc.aliases",
        kind: "properties_changed",
        patch: { aliases: [...input.aliases] },
      })
    }),
})

export const setDocReview = Command.make("doc.review", {
  input: Schema.Struct({ docId: DocId, ...SetDocReviewInput.fields }),
  output: DocNode,
  authorize: onDoc("doc.settings"),
  run: (input) =>
    Effect.gen(function* () {
      const authz = yield* Authz
      if (input.ownerUserId !== null) {
        const role = yield* authz.workspaceRole(input.ownerUserId)
        if (role === null) {
          return yield* new ValidationError({
            message: "The review owner must be an active member",
            field: "ownerUserId",
          })
        }
      }
      return yield* changeDoc({
        docId: input.docId,
        action: "doc.review",
        kind: "review_changed",
        patch: {
          reviewEveryDays: input.reviewEveryDays,
          ownerUserId: input.ownerUserId,
          reviewNotifiedAt: null,
        },
      })
    }),
})

export const verifyDoc = Command.make("doc.verify", {
  input: Schema.Struct({ docId: DocId }),
  output: DocNode,
  authorize: onDoc("doc.update"),
  run: (input) =>
    changeDoc({
      docId: input.docId,
      action: "doc.verify",
      kind: "verified",
      patch: { verifiedAt: new Date(), reviewNotifiedAt: null },
    }),
})

export const grantDocAccess = Command.make("doc.access.grant", {
  input: Schema.Struct({ docId: DocId, ...DocAccessInput.fields }),
  output: DocNode,
  authorize: onDoc("doc.manage_access"),
  run: (input) =>
    Effect.gen(function* () {
      const store = yield* DocsStore
      const userId = yield* currentUser("doc.access.grant")
      const doc = yield* loadDoc(input.docId)
      if (doc.projectId !== null) yield* assertWritable(doc.projectId)
      const principal = yield* resolveGrantee(input, doc.projectId)
      yield* store.deleteAccess(input.docId, principal)
      yield* store.insertAccess({
        resourceId: input.docId,
        principal,
        role: input.role,
        grantedBy: userId,
      })
      yield* record({
        action: "doc.access.grant",
        entityId: input.docId,
        entityType: "doc",
        projectId: doc.projectId,
        details: {
          principalType: input.principalType,
          principalId: input.principalId,
          role: input.role,
        },
      })
      yield* emit({
        _tag: "DocChanged",
        kind: "access_changed",
        docId: input.docId,
        entityId: input.docId,
        projectId: doc.projectId,
        actorId: userId,
        version: doc.version,
      })
      return toNode(doc)
    }),
})

export const revokeDocAccess = Command.make("doc.access.revoke", {
  input: Schema.Struct({ docId: DocId, ...DocRevokeInput.fields }),
  output: DocNode,
  authorize: onDoc("doc.manage_access"),
  run: (input) =>
    Effect.gen(function* () {
      const store = yield* DocsStore
      const userId = yield* currentUser("doc.access.revoke")
      const doc = yield* loadDoc(input.docId)
      if (doc.projectId !== null) yield* assertWritable(doc.projectId)
      const principal = yield* resolvePrincipal(input)
      yield* store.deleteAccess(input.docId, principal)
      yield* record({
        action: "doc.access.revoke",
        entityId: input.docId,
        entityType: "doc",
        projectId: doc.projectId,
        details: { principalType: input.principalType, principalId: input.principalId },
      })
      yield* emit({
        _tag: "DocChanged",
        kind: "access_changed",
        docId: input.docId,
        entityId: input.docId,
        projectId: doc.projectId,
        actorId: userId,
        version: doc.version,
      })
      return toNode(doc)
    }),
})

export const createDocVersion = Command.make("doc.version.create", {
  input: Schema.Struct({ docId: DocId, ...CreateVersionInput.fields }),
  output: DocVersion,
  authorize: onDoc("doc.update"),
  // Before the transaction: the live edits are stored in one of their own, then snapshotted.
  prepare: (input) =>
    Effect.gen(function* () {
      const live = yield* LiveDocuments
      yield* live.flush(input.docId)
    }),
  run: (input) =>
    Effect.gen(function* () {
      const userId = yield* currentUser("doc.version.create")
      const doc = yield* loadDoc(input.docId)
      if (doc.projectId !== null) yield* assertWritable(doc.projectId)
      const number = yield* snapshotDoc(input.docId, "named", input.label, userId)
      const reads = yield* DocsReads
      const row = yield* reads.findVersionByNumber(input.docId, number)
      if (row === undefined) return yield* new NotFound({ entity: "doc_version", id: input.docId })
      yield* record({
        action: "doc.version.create",
        entityId: input.docId,
        entityType: "doc",
        projectId: doc.projectId,
        details: { version: number },
      })
      yield* emit({
        _tag: "DocChanged",
        kind: "version_created",
        docId: input.docId,
        entityId: input.docId,
        projectId: doc.projectId,
        actorId: userId,
        version: doc.version,
      })
      return toVersion(row)
    }),
})

export const restoreDocVersion = Command.make("doc.version.restore", {
  input: Schema.Struct({ docId: DocId, versionId: DocVersionId }),
  output: DocNode,
  authorize: onDoc("doc.update"),
  run: (input) =>
    Effect.gen(function* () {
      const userId = yield* currentUser("doc.version.restore")
      const doc = yield* loadDoc(input.docId)
      if (doc.projectId !== null) yield* assertWritable(doc.projectId)
      const reads = yield* DocsReads
      const row = yield* reads.findVersion(input.docId, input.versionId)
      if (row === undefined)
        return yield* new NotFound({ entity: "doc_version", id: input.versionId })
      yield* restoreVersion(input.versionId, userId)
      return toNode(yield* loadDoc(input.docId))
    }),
})

/**
 * Replaces a doc's content with Markdown, the approved form of an AI-proposed edit. It writes
 * through `replaceDocState`, the same path version restore uses. `baseContentHash` is the
 * `contentFingerprint` of the content the edit was proposed against; when the doc changed since,
 * the edit answers `Conflict` instead of overwriting the newer content.
 */
export const applyDocEdit = Command.make("doc.edit.apply", {
  input: Schema.Struct({
    docId: DocId,
    markdown: Schema.String.check(Schema.isMaxLength(2_000_000)),
    baseContentHash: Schema.optionalKey(Schema.String),
  }),
  output: DocNode,
  authorize: onDoc("doc.update"),
  prepare: (input) => markdownDoc(input.markdown, "markdown"),
  run: (input, json) =>
    Effect.gen(function* () {
      const userId = yield* currentUser("doc.edit.apply")
      const doc = yield* loadDoc(input.docId)
      if (doc.projectId !== null) yield* assertWritable(doc.projectId)
      if (input.baseContentHash !== undefined) {
        const reads = yield* DocsReads
        const current = yield* reads.findDocContent(input.docId)
        if (current === undefined || contentFingerprint(current.content) !== input.baseContentHash)
          return yield* new Conflict({
            message: "The document changed after this edit was proposed",
          })
      }
      yield* replaceDocState(input.docId, json, userId, {
        action: "doc.ai_edit_applied",
        details: {},
        versionKind: "auto",
      })
      return toNode(yield* loadDoc(input.docId))
    }),
})
