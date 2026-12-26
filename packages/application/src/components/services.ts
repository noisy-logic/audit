/**
 * Core's services as components reach them: each runs the app's own commands and queries, as the
 * actor the runtime provides (a component acting for a person, or as itself), so components get
 * the same authorization, audit entries, references and events as the app's own screens. Reads
 * answer `null` (or leave an item out) where the person may not see it.
 */
import { type ComponentActor, CurrentActor } from "@audit/domain/actor"
import type { ChangeReason } from "@audit/domain/components/links"
import type { ComponentId } from "@audit/domain/components/manifest"
import type { ComponentDelegation } from "@audit/domain/components/schema"
import { Forbidden, NotFound, ValidationError } from "@audit/domain/errors"
import {
  BoardId,
  ChannelId,
  ColumnId,
  DocId,
  EntityId,
  MessageId,
  ProjectId,
  TaskId,
  TeamId,
  UserId,
} from "@audit/domain/ids"
import { policyRequiresTwoFactor } from "@audit/domain/identity/schema"
import { isPrivileged } from "@audit/domain/permissions"
import { Effect, Schema } from "effect"
import { Authz } from "../authz.ts"
import { editMessage, postMessage } from "../chat/commands.ts"
import { visibleMessageRow } from "../chat/queries.ts"
import * as Command from "../command.ts"
import { currentUser } from "../current-user.ts"
import { createDoc, importDoc, renameDoc } from "../docs/commands.ts"
import { getDoc } from "../docs/queries.ts"
import { IdentityReads } from "../identity/ports.ts"
import { ProjectStore } from "../projects/ports.ts"
import { boardFor, sidebarProjects } from "../projects/queries.ts"
import { maskRichTexts } from "../references.ts"
import { markdownDoc, storedRichDoc } from "../rich-text.ts"
import { taskRows, toCards } from "../tasks/cards.ts"
import { createComment, createTask, moveTask, updateTask } from "../tasks/commands.ts"
import { taskByNumber, taskDetail } from "../tasks/queries.ts"
import { record } from "../trail.ts"
import { InstanceSignals } from "../shared/signals.ts"
import { ComponentData, type ComponentDelegationRow } from "./ports.ts"

const invalid = (message: string, field?: string) =>
  new ValidationError(field === undefined ? { message } : { message, field })

/** Decodes an id a component passed, refusing anything that is not one. */
const idOf = <S extends Schema.Top>(schema: S, value: string, field: string) =>
  Schema.is(schema)(value)
    ? Effect.succeed(value as S["Type"])
    : Effect.fail(invalid(`${field} is not an id`, field))

/**
 * The actor of a component acting for `userId` (`null`: as itself). A person who is no longer an
 * active member cannot be acted for.
 */
export const componentActor = (
  componentId: ComponentId,
  userId: string | null,
  assistant: boolean,
) =>
  Effect.gen(function* () {
    if (userId === null) {
      return {
        _tag: "component",
        componentId,
        onBehalfOf: null,
        role: null,
        assistant: false,
      } satisfies ComponentActor
    }
    if (!Schema.is(UserId)(userId)) return yield* invalid("userId is not a member id", "userId")
    const role = yield* (yield* Authz).workspaceRole(userId)
    if (role === null) {
      return yield* new Forbidden({
        action: "component.act",
        message: "That person is no longer an active member",
      })
    }
    return {
      _tag: "component",
      componentId,
      onBehalfOf: userId,
      role,
      assistant,
    } satisfies ComponentActor
  })

/** `null` instead of the refusal for something the actor may not see. */
const orNull = <A, E, R>(read: Effect.Effect<A, E, R>) =>
  read.pipe(
    Effect.catchIf(
      (error) =>
        typeof error === "object" &&
        error !== null &&
        "_tag" in error &&
        (error._tag === "NotFound" || error._tag === "Forbidden"),
      () => Effect.succeed(null),
    ),
  )

// --- Tasks -----------------------------------------------------------------------------------

const taskSummary = (card: {
  readonly id: string
  readonly key: string
  readonly title: string
  readonly projectId: string
  readonly boardId: string
  readonly columnId: string
  readonly columnCategory: string
  readonly dueAt: Date | null
  readonly assignees: ReadonlyArray<string>
}) => ({
  id: card.id,
  key: card.key,
  title: card.title,
  projectId: card.projectId,
  boardId: card.boardId,
  columnId: card.columnId,
  done: card.columnCategory === "done",
  dueAt: card.dueAt,
  assignees: [...card.assignees],
})

export const getTask = (taskId: string) =>
  Effect.gen(function* () {
    if (!Schema.is(TaskId)(taskId)) return null
    const detail = yield* orNull(taskDetail(taskId))
    return detail === null ? null : taskSummary(detail)
  })

/** The widest window `dueTasksFor` reads: a year and a day. */
const DUE_WINDOW_MS = 367 * 24 * 60 * 60 * 1000

/**
 * The tasks the actor sees whose due date is in `[from, to)`, in one project or in all of them:
 * what a calendar shows of the tasks, which keep their due dates in core.
 */
export const dueTasksFor = (input: {
  readonly from: Date
  readonly to: Date
  readonly projectId?: string | undefined
}) =>
  Effect.gen(function* () {
    const { from, to, projectId } = input
    if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || to <= from) {
      return yield* invalid("to must be after from", "to")
    }
    if (to.getTime() - from.getTime() > DUE_WINDOW_MS) {
      return yield* invalid("the window may span at most a year", "to")
    }
    if (projectId !== undefined && !Schema.is(ProjectId)(projectId)) return []
    const cards = yield* toCards(
      yield* taskRows({
        dueFrom: from,
        dueTo: to,
        ...(projectId === undefined ? {} : { projectId }),
      }),
    )
    return cards.map(taskSummary)
  })

/**
 * A live team: a workspace team (`projectId` null) or a project's own; `null` for anything else.
 * Only its id and scope, which say who an invitation to it reaches.
 */
export const teamFor = (teamId: string) =>
  Effect.gen(function* () {
    if (!Schema.is(TeamId)(teamId)) return null
    const scope = yield* (yield* ProjectStore).findLiveTeamScope(teamId)
    return scope === undefined ? null : { id: teamId, projectId: scope.projectId as string | null }
  })

/**
 * Rich texts as the actor may see them: links and mentions of things they may not read keep
 * their place but lose their title.
 */
export const maskedTexts = (values: ReadonlyArray<unknown>) => maskRichTexts(values)

/**
 * Rich text as it is stored when the actor writes it: cleaned and checked like a doc, and the
 * titles of links they could not see put back from `previous`, the text it replaces.
 */
export const storedText = (value: unknown, previous: unknown) =>
  storedRichDoc(value, "text", "doc", previous ?? undefined)

/** The component's own items among `ids`, deleted ones too, as it reads its items back. */
export const itemDetailsOf = (componentId: string, ids: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    if (ids.length > ITEM_TEXTS_MAX * 5) {
      return yield* invalid(`At most ${ITEM_TEXTS_MAX * 5} items per call`, "itemIds")
    }
    return (yield* (yield* ComponentData).itemDetails(componentId, entityIds(ids))).map((row) => ({
      id: row.id as string,
      type: row.type,
      title: row.title,
      parentId: row.parentId as string | null,
      projectId: row.projectId as string | null,
      restricted: row.restricted,
      version: row.version,
      createdBy: row.createdBy as string | null,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      deleted: row.deleted,
    }))
  })

/** The most titles `titledItemsOf` looks for at once. */
const TITLES_MAX = 100

/** The component's live items of its type `name` named by one of `titles` (lowercase). */
export const titledItemsOf = (componentId: string, name: string, titles: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    if (titles.length > TITLES_MAX) {
      return yield* invalid(`At most ${TITLES_MAX} titles per call`, "titles")
    }
    const data = yield* ComponentData
    const type = /^[a-z][a-z0-9_]{0,39}$/.test(name)
      ? yield* data.ownItemType(componentId, name)
      : undefined
    if (type === undefined) return yield* invalid(`${name} is not an item type`, "type")
    return (yield* data.titledItems(componentId, type.type, titles)).map((row) => ({
      id: row.id as string,
      title: row.title,
    }))
  })

/** A board's columns in order, or `null` when the actor may not read the board. */
export const boardColumnsFor = (boardId: string) =>
  Effect.gen(function* () {
    if (!Schema.is(BoardId)(boardId)) return null
    const board = yield* orNull(boardFor(boardId))
    return board === null
      ? null
      : board.columns.map((column) => ({
          id: column.id as string,
          name: column.name,
          category: column.category,
        }))
  })

/** A task by its key (`ENG-142`) among the projects the actor sees. */
export const findTaskByKey = (key: string) =>
  Effect.gen(function* () {
    const match = /^([A-Za-z][A-Za-z0-9]*)-(\d+)$/.exec(key.trim())
    if (match === null) return null
    const projects = yield* sidebarProjects()
    const project = projects.find(
      (candidate) => candidate.key.toUpperCase() === match[1]!.toUpperCase(),
    )
    if (project === undefined) return null
    const detail = yield* orNull(taskByNumber(project.id, Number(match[2])))
    return detail === null ? null : taskSummary(detail)
  })

const description = (markdown: string | undefined) =>
  markdown === undefined
    ? Effect.succeed({})
    : Effect.map(markdownDoc(markdown, "markdown"), (json) => ({ description: json }))

export const createTaskFor = (input: {
  readonly boardId: string
  readonly title: string
  readonly markdown?: string
  readonly columnId?: string
  readonly assignees?: ReadonlyArray<string>
  readonly dueAt?: Date | null
}) =>
  Effect.gen(function* () {
    const boardId = yield* idOf(BoardId, input.boardId, "boardId")
    const columnId =
      input.columnId === undefined ? undefined : yield* idOf(ColumnId, input.columnId, "columnId")
    const assignees =
      input.assignees === undefined
        ? undefined
        : yield* Effect.forEach(input.assignees, (id) => idOf(UserId, id, "assignees"))
    const card = yield* createTask.execute({
      boardId,
      title: input.title,
      ...(yield* description(input.markdown)),
      ...(columnId === undefined ? {} : { columnId }),
      ...(assignees === undefined ? {} : { assignees }),
      ...(input.dueAt === undefined ? {} : { dueAt: input.dueAt }),
    })
    return taskSummary(card)
  })

export const updateTaskFor = (
  taskId: string,
  patch: {
    readonly title?: string
    readonly markdown?: string
    readonly assignees?: ReadonlyArray<string>
    readonly dueAt?: Date | null
  },
  reason?: ChangeReason,
) =>
  Effect.gen(function* () {
    const id = yield* idOf(TaskId, taskId, "taskId")
    const assignees =
      patch.assignees === undefined
        ? undefined
        : yield* Effect.forEach(patch.assignees, (user) => idOf(UserId, user, "assignees"))
    const card = yield* updateTask.execute({
      taskId: id,
      ...(patch.title === undefined ? {} : { title: patch.title }),
      ...(yield* description(patch.markdown)),
      ...(assignees === undefined ? {} : { assignees }),
      ...(patch.dueAt === undefined ? {} : { dueAt: patch.dueAt }),
      ...(reason === undefined ? {} : { reason }),
    })
    return taskSummary(card)
  })

export const moveTaskFor = (taskId: string, columnId: string, reason?: ChangeReason) =>
  Effect.gen(function* () {
    const card = yield* moveTask.execute({
      taskId: yield* idOf(TaskId, taskId, "taskId"),
      columnId: yield* idOf(ColumnId, columnId, "columnId"),
      afterTaskId: null,
      ...(reason === undefined ? {} : { reason }),
    })
    return taskSummary(card)
  })

export const commentOnTask = (taskId: string, markdown: string) =>
  Effect.gen(function* () {
    const comment = yield* createComment.execute({
      taskId: yield* idOf(TaskId, taskId, "taskId"),
      body: yield* markdownDoc(markdown, "markdown"),
    })
    return { id: comment.id as string }
  })

// --- Docs ------------------------------------------------------------------------------------

const docSummary = (doc: {
  readonly id: string
  readonly title: string
  readonly parentId: string
  readonly projectId: string | null
}) => ({ id: doc.id, title: doc.title, parentId: doc.parentId, projectId: doc.projectId })

export const getDocFor = (docId: string) =>
  Effect.gen(function* () {
    if (!Schema.is(DocId)(docId)) return null
    const doc = yield* orNull(getDoc(docId))
    return doc === null ? null : docSummary(doc)
  })

/**
 * A doc under `parentId`, whatever kind of container that is (a project's docs, a folder, a
 * doc): core decides where it may go, so this keeps working as the doc tree changes.
 */
export const createDocFor = (input: {
  readonly parentId: string
  readonly title: string
  readonly markdown?: string
}) =>
  Effect.gen(function* () {
    const parentId = yield* idOf(EntityId, input.parentId, "parentId")
    const doc =
      input.markdown === undefined
        ? yield* createDoc.execute({ parentId, title: input.title })
        : yield* importDoc.execute({ parentId, title: input.title, markdown: input.markdown })
    return docSummary(doc)
  })

export const renameDocFor = (docId: string, title: string) =>
  Effect.gen(function* () {
    const doc = yield* renameDoc.execute({ docId: yield* idOf(DocId, docId, "docId"), title })
    return docSummary(doc)
  })

// --- Chat ------------------------------------------------------------------------------------

export const postMessageFor = (
  channelId: string,
  markdown: string,
  threadRootId: string | undefined,
) =>
  Effect.gen(function* () {
    const message = yield* postMessage.execute({
      channelId: yield* idOf(ChannelId, channelId, "channelId"),
      body: yield* markdownDoc(markdown, "markdown", "message"),
      ...(threadRootId === undefined
        ? {}
        : { threadRootId: yield* idOf(MessageId, threadRootId, "threadRootId") }),
    })
    return { messageId: message.id as string }
  })

/** A live message the actor may read, with its channel and the root it replies to. */
export const getMessageFor = (messageId: string) =>
  Effect.gen(function* () {
    if (!Schema.is(MessageId)(messageId)) return null
    const row = yield* orNull(visibleMessageRow(messageId))
    return row === null || row.deletedAt !== null
      ? null
      : {
          id: row.id as string,
          channelId: row.channelId as string,
          threadRootId: row.threadRootId as string | null,
        }
  })

export const editMessageFor = (messageId: string, markdown: string) =>
  Effect.gen(function* () {
    yield* editMessage.execute({
      messageId: yield* idOf(MessageId, messageId, "messageId"),
      body: yield* markdownDoc(markdown, "markdown", "message"),
    })
  })

// --- Projects, files, references, tags -------------------------------------------------------

export const listProjectsFor = Effect.gen(function* () {
  const projects = yield* sidebarProjects()
  return projects
    .filter((project) => !project.metadataOnly)
    .map((project) => ({
      id: project.id as string,
      key: project.key as string,
      name: project.name,
      archived: project.status === "archived",
      defaultBoardId: project.defaultBoardId as string | null,
    }))
})

export const getProjectFor = (projectId: string) =>
  Effect.map(listProjectsFor, (projects) => projects.find((p) => p.id === projectId) ?? null)

/** The ids a component passed that are ids at all; the others can never be readable. */
const entityIds = (ids: ReadonlyArray<string>) => ids.filter(Schema.is(EntityId))

export const readableItems = (userId: string, ids: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    if (!Schema.is(UserId)(userId)) return []
    const data = yield* ComponentData
    return (yield* data.readable(userId, entityIds(ids))) as ReadonlyArray<string>
  })

/** At most this many items per `host.items.text` call: one query, bounded. */
const ITEM_TEXTS_MAX = 200

/**
 * The indexed text of any items, read as the system (`content.read_all`): the component answers a
 * person only from what `readableItems` keeps.
 */
export const itemTexts = (ids: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    if (ids.length > ITEM_TEXTS_MAX) {
      return yield* invalid(`At most ${ITEM_TEXTS_MAX} items per call`, "itemIds")
    }
    return yield* (yield* ComponentData).itemTexts(entityIds(ids))
  })

/** At most this many ids per `host.items.scan` page. */
const ITEM_SCAN_MAX = 1000

/** Every live item of a searchable type, a page at a time by id (`content.read_all`). */
export const itemScan = (page: { readonly after: string | null; readonly limit: number }) =>
  Effect.gen(function* () {
    if (!Number.isInteger(page.limit) || page.limit < 1 || page.limit > ITEM_SCAN_MAX) {
      return yield* invalid(`limit is 1 to ${ITEM_SCAN_MAX}`, "limit")
    }
    const after = page.after === null ? null : yield* idOf(EntityId, page.after, "after")
    return (yield* (yield* ComponentData).itemScan(after, page.limit)) as ReadonlyArray<{
      readonly id: string
      readonly type: string
    }>
  })

/**
 * The indexed text of those items `userId` may read, live ones only, with the replies they may
 * read: `itemTexts` filtered in the host, so a component cannot forget to.
 */
export const itemTextsFor = (userId: string, ids: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const texts = yield* itemTexts(ids)
    if (!Schema.is(UserId)(userId)) return []
    const live = texts.filter((item) => !item.deleted)
    const asked = live.flatMap((item) => [item.id, ...item.replies.map((reply) => reply.id)])
    if (asked.length === 0) return []
    const readable = new Set<string>(
      yield* (yield* ComponentData).readable(userId, entityIds(asked)),
    )
    return live
      .filter((item) => readable.has(item.id))
      .map((item) => ({
        ...item,
        replies: item.replies.filter((reply) => readable.has(reply.id)),
      }))
  })

/**
 * An item as `userId` may see it: its type, title, parent and project, or `null` when they may
 * not read it or it does not exist (the same answer, so it tells nothing).
 */
export const itemFor = (userId: string, itemId: string) =>
  Effect.gen(function* () {
    if (!Schema.is(UserId)(userId) || !Schema.is(EntityId)(itemId)) return null
    const data = yield* ComponentData
    if ((yield* data.readable(userId, [itemId])).length === 0) return null
    const item = yield* data.findItem(itemId, { lock: false })
    return item === undefined
      ? null
      : {
          id: item.id as string,
          type: item.type,
          title: item.title,
          parentId: item.parentId as string | null,
          projectId: item.projectId as string | null,
        }
  })

export const itemReferences = (
  userId: string,
  ids: ReadonlyArray<string>,
  direction: "from" | "to",
) =>
  Effect.gen(function* () {
    if (!Schema.is(UserId)(userId)) return []
    return yield* (yield* ComponentData).references(userId, entityIds(ids), direction)
  })

export const itemTags = (userId: string, ids: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    if (!Schema.is(UserId)(userId)) return {}
    const tags = yield* (yield* ComponentData).tags(userId, entityIds(ids))
    return Object.fromEntries(tags)
  })

export const fileFor = (userId: string, fileId: string) =>
  Effect.gen(function* () {
    if (!Schema.is(UserId)(userId) || !Schema.is(EntityId)(fileId)) return null
    return (yield* (yield* ComponentData).file(userId, fileId)) ?? null
  })

// --- Delegations -----------------------------------------------------------------------------

const Purpose = Schema.String.check(
  Schema.isTrimmed(),
  Schema.isMinLength(1),
  Schema.isMaxLength(200),
)

/** What a revocation answers: whose delegation it was. */
const RevokedDelegation = Schema.Struct({
  componentId: Schema.String,
  delegationId: Schema.String,
  userId: Schema.String,
})

/** Stores the acting person's consent that the component acts for them in its jobs. */
export const grantDelegation = Command.make("component.delegation.grant", {
  input: Schema.Struct({ purpose: Purpose }),
  output: Schema.String,
  authorize: () => Effect.void,
  run: ({ purpose }) =>
    Effect.gen(function* () {
      const actor = yield* CurrentActor
      if (actor._tag !== "component" || actor.onBehalfOf === null || actor.assistant) {
        return yield* new Forbidden({
          action: "component.delegation.grant",
          message: "Only a person, through a component, gives a delegation",
        })
      }
      const id = yield* (yield* ComponentData).saveDelegation(
        actor.componentId as ComponentId,
        actor.onBehalfOf,
        purpose,
      )
      yield* record({
        action: "component.delegation.grant",
        details: { componentId: actor.componentId, delegationId: id, purpose },
      })
      return id
    }),
})

/** Ends a delegation (once) and records who ended it. */
const revoked = (row: ComponentDelegationRow) =>
  Effect.gen(function* () {
    const data = yield* ComponentData
    if (row.revokedAt === null) yield* data.revokeDelegation(row.id, new Date())
    yield* record({
      action: "component.delegation.revoke",
      details: { componentId: row.componentId, delegationId: row.id, userId: row.userId },
    })
    return { componentId: row.componentId, delegationId: row.id, userId: row.userId }
  })

/**
 * Revokes a delegation: the person who gave it, or the component it was given to. Anyone else is
 * told it does not exist.
 */
const revokeDelegationCommand = Command.make("component.delegation.revoke", {
  input: Schema.Struct({ delegationId: Schema.String }),
  output: RevokedDelegation,
  authorize: () => Effect.void,
  run: ({ delegationId }) =>
    Effect.gen(function* () {
      const actor = yield* CurrentActor
      const data = yield* ComponentData
      const row = Schema.is(EntityId)(delegationId)
        ? yield* data.findDelegation(delegationId)
        : undefined
      const mine =
        row !== undefined &&
        (actor._tag === "component"
          ? row.componentId === actor.componentId
          : actor._tag === "user" && row.userId === actor.userId)
      if (!mine || row === undefined) {
        return yield* new ValidationError({ message: "No such delegation", field: "delegationId" })
      }
      return yield* revoked(row)
    }),
})

const revokeAnyDelegationCommand = Command.make("component.delegation.revoke", {
  input: Schema.Struct({ delegationId: EntityId }),
  output: RevokedDelegation,
  authorize: () => Effect.flatMap(Authz, (authz) => authz.requireCapability("members.manage")),
  run: ({ delegationId }) =>
    Effect.gen(function* () {
      const row = yield* (yield* ComponentData).findDelegation(delegationId)
      if (row === undefined) return yield* new NotFound({ entity: "delegation", id: delegationId })
      return yield* revoked(row)
    }),
})

export const DELEGATION_REVOKED_SIGNAL = "component.delegation.revoked"

/**
 * Tells the component on every instance that a delegation ended, so it can forget what it kept for
 * it (`host.delegations.onRevoked`).
 */
const announceRevoked = (ended: typeof RevokedDelegation.Type) =>
  Effect.flatMap(InstanceSignals, (signals) => signals.publish(DELEGATION_REVOKED_SIGNAL, ended))

/** Revokes a delegation the acting person gave, or the acting component holds. */
export const revokeDelegation = (delegationId: string) =>
  revokeDelegationCommand.execute({ delegationId }).pipe(Effect.tap(announceRevoked))

/** Revokes anyone's delegation, for someone who manages members. */
export const revokeAnyDelegation = (delegationId: EntityId) =>
  revokeAnyDelegationCommand.execute({ delegationId }).pipe(Effect.tap(announceRevoked))

/** The delegations people gave `componentId`, live and revoked, newest first. */
export const componentDelegations = (componentId: ComponentId) =>
  Effect.map(
    Effect.flatMap(ComponentData, (data) => data.listComponentDelegations(componentId)),
    (rows) =>
      rows.map((row) => ({
        id: row.id,
        userId: row.userId as string,
        purpose: row.purpose,
        createdAt: row.createdAt,
        revokedAt: row.revokedAt,
      })),
  )

/**
 * The person a stored delegation lets `componentId` act for, checked as of now: not revoked, the
 * person still an active member, and meeting the workspace's two-factor policy. What they may do
 * is then checked by each command as usual.
 */
export const useDelegation = (componentId: ComponentId, delegationId: string) =>
  Effect.gen(function* () {
    const refuse = (message: string) =>
      new Forbidden({ action: "component.delegation.use", message })
    if (!Schema.is(EntityId)(delegationId)) return yield* refuse("No such delegation")
    const row = yield* (yield* ComponentData).findDelegation(delegationId)
    if (row === undefined || row.componentId !== componentId) {
      return yield* refuse("No such delegation")
    }
    if (row.revokedAt !== null) return yield* refuse("The delegation was revoked")
    const authz = yield* Authz
    const rights = yield* authz.rights(row.userId)
    if (rights === null) return yield* refuse("The person is no longer an active member")
    const reads = yield* IdentityReads
    const account = yield* reads.findAccount(row.userId)
    const workspace = yield* reads.findWorkspace()
    if (
      account === undefined ||
      workspace === undefined ||
      (policyRequiresTwoFactor(workspace.settings.twoFactorPolicy, isPrivileged(rights)) &&
        account.twoFactorEnabled !== true)
    ) {
      return yield* refuse("The person does not meet the workspace's two-factor policy")
    }
    return row.userId
  })

const toDelegation = (row: ComponentDelegationRow): ComponentDelegation => ({
  id: row.id,
  componentId: row.componentId,
  userId: row.userId,
  purpose: row.purpose,
  createdAt: row.createdAt,
  revokedAt: row.revokedAt,
})

/** The signed-in person's delegations, for them to review and revoke. */
export const myDelegations = Effect.gen(function* () {
  const userId = yield* currentUser("component.delegation.list")
  return (yield* (yield* ComponentData).listDelegations(userId)).map(toDelegation)
})

/** One person's delegations, or everyone's without `userId`, for someone who manages members. */
export const listDelegations = (userId: UserId | null) =>
  Effect.gen(function* () {
    yield* (yield* Authz).requireCapability("members.manage")
    return (yield* (yield* ComponentData).listDelegations(userId)).map(toDelegation)
  })
