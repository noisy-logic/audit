/**
 * Core's services as components reach them: each runs the app's own commands and queries, as the
 * actor the runtime provides (a component acting for a person, or as itself), so components get
 * the same authorization, audit entries, references and events as the app's own screens. Reads
 * answer `null` (or leave an item out) where the person may not see it.
 */
import { type ComponentActor, CurrentActor } from "@audit/domain/actor"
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
  TaskId,
  UserId,
} from "@audit/domain/ids"
import { policyRequiresTwoFactor } from "@audit/domain/identity/schema"
import { isPrivileged } from "@audit/domain/permissions"
import { Effect, Schema } from "effect"
import { Authz } from "../authz.ts"
import { editMessage, postMessage } from "../chat/commands.ts"
import * as Command from "../command.ts"
import { currentUser } from "../current-user.ts"
import { createDoc, importDoc, renameDoc } from "../docs/commands.ts"
import { getDoc } from "../docs/queries.ts"
import { IdentityReads } from "../identity/ports.ts"
import { sidebarProjects } from "../projects/queries.ts"
import { markdownDoc } from "../rich-text.ts"
import { createComment, createTask, moveTask, updateTask } from "../tasks/commands.ts"
import { taskByNumber, taskDetail } from "../tasks/queries.ts"
import { record } from "../trail.ts"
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
    })
    return taskSummary(card)
  })

export const moveTaskFor = (taskId: string, columnId: string) =>
  Effect.gen(function* () {
    const card = yield* moveTask.execute({
      taskId: yield* idOf(TaskId, taskId, "taskId"),
      columnId: yield* idOf(ColumnId, columnId, "columnId"),
      afterTaskId: null,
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
  })

/**
 * Revokes a delegation: the person who gave it, or the component it was given to. Anyone else is
 * told it does not exist.
 */
export const revokeDelegation = Command.make("component.delegation.revoke", {
  input: Schema.Struct({ delegationId: Schema.String }),
  output: Schema.Void,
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
      yield* revoked(row)
    }),
})

/** Revokes anyone's delegation, for someone who manages members. */
export const revokeAnyDelegation = Command.make("component.delegation.revoke", {
  input: Schema.Struct({ delegationId: EntityId }),
  output: Schema.Void,
  authorize: () => Effect.flatMap(Authz, (authz) => authz.requireCapability("members.manage")),
  run: ({ delegationId }) =>
    Effect.gen(function* () {
      const row = yield* (yield* ComponentData).findDelegation(delegationId)
      if (row === undefined) return yield* new NotFound({ entity: "delegation", id: delegationId })
      yield* revoked(row)
    }),
})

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
