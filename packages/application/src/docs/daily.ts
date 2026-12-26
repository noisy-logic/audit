/**
 * Daily notes: one doc per day per person, created from the daily template in the person's
 * "Daily notes" folder. Personal notes and their folder are restricted, granted only to their
 * owner and marked personal, so workspace admins reach them only through `adminReadDoc` (recorded).
 * A project can also keep a shared daily note, visible with the project's access.
 */
import {
  DailyNoteSetting,
  DocNode,
  OpenDailyNoteInput,
  WORKSPACE_SPACE_ID,
} from "@audit/domain/docs/schema"
import type { DocChanged } from "@audit/domain/events"
import { Forbidden } from "@audit/domain/errors"
import { DocId, type EntityId, FolderId, ProjectId, type UserId } from "@audit/domain/ids"
import { withBlockIds } from "@audit/editor/links"
import type { JsonNode } from "@audit/editor/json"
import { jsonToSharedText } from "@audit/editor/text"
import { applyTemplateVars, clockVars } from "@audit/editor/template-vars"
import { DAILY_NOTE } from "@audit/editor/templates"
import { jsonToState } from "@audit/editor/ydoc"
import { Effect, Schema } from "effect"
import * as Command from "../command.ts"
import { Authz } from "../authz.ts"
import { currentUser } from "../current-user.ts"
import { createEntity, lockEntity } from "../entities.ts"
import { assertWritable } from "../projects/read.ts"
import { diff, emit, record } from "../trail.ts"
import { type DailyScope, type DocRow, DocsReads, DocsStore } from "./ports.ts"
import { syncDocLinks } from "./links.ts"
import { loadDoc, loadFolder, positionAmong, toNode } from "./read.ts"

const FOLDER_TITLE = "Daily notes"

type DocChangeKind = (typeof DocChanged.Type)["kind"]

const announce = (doc: DocRow, userId: UserId, kind: DocChangeKind) =>
  emit({
    _tag: "DocChanged",
    kind,
    docId: doc.id,
    entityId: doc.id,
    projectId: doc.projectId,
    actorId: userId,
    version: doc.version,
  })

/**
 * Personal items are granted to their owner only (manager), so nobody else, admins included,
 * inherits a role on them.
 */
const grantOwner = (id: EntityId, userId: UserId) =>
  Effect.gen(function* () {
    const store = yield* DocsStore
    yield* store.insertAccess({
      resourceId: id,
      principal: { principalType: "user", principalId: userId, principalRole: null },
      role: "manager",
      grantedBy: userId,
    })
  })

/** Creates the "Daily notes" folder of the scope; a person's is restricted and personal. */
const createDailyFolder = (scope: DailyScope, userId: UserId) =>
  Effect.gen(function* () {
    const store = yield* DocsStore
    const personal = scope.ownerId !== undefined
    const parentId: EntityId = scope.projectId ?? WORKSPACE_SPACE_ID
    const id = yield* createEntity<FolderId>({
      type: "folder",
      title: FOLDER_TITLE,
      parentId,
      projectId: scope.projectId ?? null,
      restricted: personal,
    })
    yield* store.insertFolder({
      id,
      position: yield* positionAmong(parentId, undefined),
      personalOwnerId: personal ? userId : null,
      dailyFolder: true,
    })
    if (personal) yield* grantOwner(id, userId)
    return yield* loadFolder(id)
  })

/**
 * Creates the daily note of `date` in the scope's folder `folderId`. A personal note is restricted
 * and granted to its owner too, so it stays private wherever it is moved.
 */
const createDailyDoc = (args: {
  readonly scope: DailyScope
  readonly folderId: FolderId
  readonly userId: UserId
  readonly date: string
  readonly content: Record<string, unknown>
}) =>
  Effect.gen(function* () {
    const store = yield* DocsStore
    const projectId = args.scope.projectId ?? null
    const personal = args.scope.ownerId !== undefined
    const text = jsonToSharedText(args.content)
    const id = yield* createEntity<DocId>({
      type: "doc",
      title: args.date,
      searchText: text,
      parentId: args.folderId,
      projectId,
      restricted: personal,
    })
    yield* store.insertDoc({
      id,
      projectId,
      position: yield* positionAmong(args.folderId, undefined),
      ownerUserId: args.userId,
      personalOwnerId: personal ? args.userId : null,
      dailyDate: args.date,
      ydoc: jsonToState(args.content),
      content: args.content,
      contentText: text,
      lastEditedBy: args.userId,
      lastEditedAt: new Date(),
    })
    if (personal) yield* grantOwner(id, args.userId)
    // Content stored here bypasses the editor save, so its links, anchors and tags sync here.
    yield* syncDocLinks(id, args.content as JsonNode)
    return yield* loadDoc(id)
  })

/** Creates the daily note of `date` (see `openDailyNote`, which callers use). */
export const createDailyNote = Command.make("doc.daily.create", {
  input: OpenDailyNoteInput,
  output: DocNode,
  authorize: (input) =>
    Effect.gen(function* () {
      const authz = yield* Authz
      yield* authz.requireOn("doc.create", input.projectId ?? WORKSPACE_SPACE_ID)
    }),
  run: (input) =>
    Effect.gen(function* () {
      const reads = yield* DocsReads
      const userId = yield* currentUser("doc.daily.create")
      const projectId = input.projectId
      const scope: DailyScope = projectId === undefined ? { ownerId: userId } : { projectId }
      if (projectId === undefined) {
        // One open per person at a time, so two tabs never create the same day twice.
        yield* lockEntity(userId as EntityId, "user")
      } else {
        yield* lockEntity(projectId, "project")
        yield* assertWritable(projectId)
        if (!(yield* reads.projectDailyNotes(projectId))) {
          return yield* new Forbidden({
            action: "doc.daily.create",
            message: "This project does not keep a shared daily note",
          })
        }
      }
      // Created meanwhile by another request of the same person or project.
      const existing = yield* reads.findDailyNote(scope, input.date)
      if (existing !== undefined) {
        yield* record({
          action: "doc.daily.open",
          entityId: existing.id,
          entityType: "doc",
          projectId: existing.projectId,
          details: { date: input.date },
        })
        return toNode(existing)
      }

      let folder = yield* reads.findDailyFolder(scope)
      if (folder === undefined) {
        folder = yield* createDailyFolder(scope, userId)
        yield* record({
          action: "doc.daily.folder",
          entityId: folder.id,
          entityType: "folder",
          projectId: folder.projectId,
        })
        yield* emit({
          _tag: "FolderChanged",
          kind: "created",
          folderId: folder.id,
          entityId: folder.id,
          projectId: folder.projectId,
          actorId: userId,
          version: folder.version,
        })
      }

      const timezone = yield* reads.findTimezone(userId)
      // Headings carry ids at once, so the new note's sections are link targets.
      const content = withBlockIds(
        applyTemplateVars(DAILY_NOTE, {
          title: input.date,
          date: input.date,
          time: clockVars(new Date(), timezone).time,
        }),
        ["heading"],
      ) as Record<string, unknown>
      const note = yield* createDailyDoc({
        scope,
        folderId: folder.id,
        userId,
        date: input.date,
        content,
      })
      yield* record({
        action: "doc.daily.create",
        entityId: note.id,
        entityType: "doc",
        projectId: note.projectId,
        details: { date: input.date, shared: projectId !== undefined },
      })
      yield* announce(note, userId, "created")
      return toNode(note)
    }),
})

/**
 * The daily note of `date`: an existing one is returned as is (a read), a missing one is created
 * from the daily template (a recorded command).
 */
export const openDailyNote = (input: OpenDailyNoteInput) =>
  Effect.gen(function* () {
    const authz = yield* Authz
    const reads = yield* DocsReads
    yield* authz.requireOn("doc.create", input.projectId ?? WORKSPACE_SPACE_ID)
    const userId = yield* currentUser("doc.daily.open")
    const scope: DailyScope =
      input.projectId === undefined ? { ownerId: userId } : { projectId: input.projectId }
    const existing = yield* reads.findDailyNote(scope, input.date)
    if (existing !== undefined) return toNode(existing)
    return yield* createDailyNote.execute(input)
  })

/** Whether a project keeps a shared daily note; readable by anyone who sees the project. */
export const projectDailyNoteSetting = (projectId: ProjectId) =>
  Effect.gen(function* () {
    const authz = yield* Authz
    yield* authz.requireOn("project.read", projectId)
    const reads = yield* DocsReads
    return { enabled: yield* reads.projectDailyNotes(projectId) } satisfies DailyNoteSetting
  })

export const setProjectDailyNotes = Command.make("project.daily_notes", {
  input: Schema.Struct({ projectId: ProjectId, ...DailyNoteSetting.fields }),
  output: DailyNoteSetting,
  authorize: (input) =>
    Effect.gen(function* () {
      const authz = yield* Authz
      yield* authz.requireOn("project.settings", input.projectId)
    }),
  run: (input) =>
    Effect.gen(function* () {
      const store = yield* DocsStore
      const reads = yield* DocsReads
      yield* currentUser("project.daily_notes")
      yield* lockEntity(input.projectId, "project")
      yield* assertWritable(input.projectId)
      const before = yield* reads.projectDailyNotes(input.projectId)
      if (before !== input.enabled) {
        yield* store.setProjectDailyNotes(input.projectId, input.enabled)
        yield* record({
          action: "project.daily_notes",
          entityId: input.projectId,
          entityType: "project",
          projectId: input.projectId,
          diff: diff({ dailyNotes: before }, { dailyNotes: input.enabled }, ["dailyNotes"]),
        })
      }
      return { enabled: input.enabled }
    }),
})
