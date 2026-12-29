/**
 * Core's services as components reach them: each runs the app's own commands and queries, as the
 * actor the runtime provides (a component acting for a person, or as itself), so components get
 * the same authorization, audit entries, references and events as the app's own screens. Reads
 * answer `null` (or leave an item out) where the person may not see it.
 */
import { type ComponentActor, CurrentActor } from "@audit/domain/actor"
import type { Message } from "@audit/domain/chat/schema"
import type { ChangeReason } from "@audit/domain/components/links"
import type { ComponentId } from "@audit/domain/components/manifest"
import type { ComponentDelegation } from "@audit/domain/components/schema"
import { Forbidden, NotFound, ValidationError } from "@audit/domain/errors"
import { WORKSPACE_SPACE_ID } from "@audit/domain/docs/schema"
import { type Priority, RelationKind } from "@audit/domain/tasks/schema"
import { jsonToMarkdown, markdownToJson } from "@audit/editor/markdown"
import { isJsonNode } from "@audit/editor/json"
import { jsonToSharedText, jsonToText } from "@audit/editor/text"
import type { RichDocKind } from "@audit/editor/sanitize"
import {
  BoardId,
  ChannelId,
  ColumnId,
  CommentId,
  DocId,
  EntityId,
  MessageId,
  ProjectId,
  TaskId,
  TeamId,
  UserId,
} from "@audit/domain/ids"
import { policyRequiresTwoFactor } from "@audit/domain/identity/schema"
import { parseTaskRef, taskRef } from "@audit/domain/projects/refs"
import type { ProjectSummary } from "@audit/domain/projects/schema"
import { isPrivileged } from "@audit/domain/permissions"
import { Effect, Schema } from "effect"
import { Authz } from "../authz.ts"
import { editMessage, postMessage } from "../chat/commands.ts"
import { messagePage, threadView, visibleMessageRow } from "../chat/queries.ts"
import * as Command from "../command.ts"
import { currentUser } from "../current-user.ts"
import { applyUpkeepEdit, blockFingerprint, locateQuote } from "../docs/block-edit.ts"
import { createDocComment } from "../docs/comments.ts"
import { applyDocEdit, createDoc, importDoc, renameDoc } from "../docs/commands.ts"
import { contentFingerprint } from "../docs/content.ts"
import { type DocSection, docSections } from "../docs/sections.ts"
import { type Placement, resolveLinks, vetLinkTargets } from "../docs/links.ts"
import { DocsReads } from "../docs/ports.ts"
import { getDoc } from "../docs/queries.ts"
import { loadDoc } from "../docs/read.ts"
import { linkUnlinkedMention, unlinkedMentions } from "../docs/unlinked.ts"
import { IdentityReads } from "../identity/ports.ts"
import { ProjectStore } from "../projects/ports.ts"
import { boardFor, sidebarProjects } from "../projects/queries.ts"
import { projectSummaries } from "../projects/read.ts"
import { projectAt } from "../projects/slugs.ts"
import { maskRichText, maskRichTexts } from "../references.ts"
import { markdownDoc, storedRichDoc } from "../rich-text.ts"
import { taskRows } from "../tasks/cards.ts"
import { TaskReads, type TaskRow } from "../tasks/ports.ts"
import { createComment, createTask, linkTask, moveTask, updateTask } from "../tasks/commands.ts"
import { taskByNumber, taskDetail } from "../tasks/queries.ts"
import { record } from "../trail.ts"
import { InstanceSignals } from "../shared/signals.ts"
import { ItemTypeStore, itemRoutes } from "../items.ts"
import {
  ComponentData,
  type ComponentDelegationRow,
  type ItemLinkRow,
  type ItemTextRow,
  type ListedItemRow,
} from "./ports.ts"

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
  readonly ref: string | null
  readonly number: number
  readonly title: string
  readonly projectId: string
  readonly boardId: string
  readonly columnId: string
  readonly columnCategory: string
  readonly priority: Priority
  readonly dueAt: Date | null
  readonly assignees: ReadonlyArray<string>
  readonly updatedAt: Date
}) => ({
  id: card.id,
  ref: card.ref,
  number: card.number,
  title: card.title,
  projectId: card.projectId,
  boardId: card.boardId,
  columnId: card.columnId,
  done: card.columnCategory === "done",
  priority: card.priority,
  dueAt: card.dueAt,
  assignees: [...card.assignees],
  updatedAt: card.updatedAt,
})

// --- Links in what a component writes --------------------------------------------------------

/**
 * Where links in text written into `itemId` (a board, a task, a channel) resolve from: docs at the
 * top of its project come first, then the rest of the project, then the workspace.
 */
const placementOf = (itemId: string) =>
  Effect.gen(function* () {
    const item = Schema.is(EntityId)(itemId)
      ? yield* (yield* ComponentData).findItem(itemId, { lock: false })
      : undefined
    const projectId = (item?.projectId as string | null | undefined) ?? null
    return {
      parentId: (projectId ?? (item === undefined ? WORKSPACE_SPACE_ID : itemId)) as EntityId,
      projectId,
    } satisfies Placement
  })

/**
 * Markdown a component writes for the acting person, as clean rich text: ids written into it that
 * the person may not see are dropped (the link stays, unresolved), then `[[wikilinks]]` resolve by
 * name among what they may see, as an import from `placement` would.
 */
const writtenMarkdown = (
  markdown: string,
  field: string,
  kind: RichDocKind,
  placement: Placement,
) =>
  Effect.gen(function* () {
    const parsed = yield* markdownDoc(markdown, field, kind)
    return (yield* resolveLinks(yield* vetLinkTargets(null, parsed), placement)).json
  })

/** The most characters `linkedMarkdownFor` resolves. */
const LINKED_MARKDOWN_MAX = 200_000

/**
 * Markdown with its `[[wikilinks]]` resolved for the actor among what they may see, as lossless
 * Markdown whose link comments carry the targets; the text itself when nothing resolved. Text
 * that is filed nowhere (an answer) resolves doc links from the workspace space.
 */
export const linkedMarkdownFor = (markdown: string) =>
  Effect.gen(function* () {
    if (markdown.length > LINKED_MARKDOWN_MAX) {
      return yield* invalid(`At most ${LINKED_MARKDOWN_MAX} characters`, "markdown")
    }
    const parsed = markdownToJson(markdown)
    const vetted = yield* vetLinkTargets(null, parsed)
    const resolved = (yield* resolveLinks(vetted, {
      parentId: WORKSPACE_SPACE_ID as EntityId,
      projectId: null,
    })).json
    return resolved === parsed ? markdown : jsonToMarkdown(resolved, { mode: "lossless" })
  })

export const getTask = (taskId: string) =>
  Effect.gen(function* () {
    if (!Schema.is(TaskId)(taskId)) return null
    const detail = yield* orNull(taskDetail(taskId))
    return detail === null ? null : taskSummary(detail)
  })

/**
 * `taskSummary` of task rows: their assignees are the one thing a row lacks, so a component's list
 * of tasks costs one read more, not a card's counts and access checks.
 */
const summariesOf = (rows: ReadonlyArray<TaskRow>) =>
  Effect.gen(function* () {
    if (rows.length === 0) return []
    const assignees = Map.groupBy(
      yield* (yield* TaskReads).listAssigneesOf(rows.map((row) => row.id)),
      (row) => row.taskId,
    )
    return rows.map((row) =>
      taskSummary({
        ...row,
        ref: row.projectSlug === null ? null : taskRef(row.projectSlug, row.number),
        assignees: (assignees.get(row.id) ?? []).map((item) => item.userId),
      }),
    )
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
    return yield* summariesOf(
      yield* taskRows({
        dueFrom: from,
        dueTo: to,
        ...(projectId === undefined ? {} : { projectId }),
      }),
    )
  })

/** The most tasks one `tasksFor` call answers. */
const TASK_LIST_MAX = 200

/**
 * The live tasks the actor sees that match every condition given, most recently changed first:
 * assigned to a person, open only, in a project or on a board, changed in `[updatedFrom,
 * updatedTo)`. At most `limit` (1 to 200, 50 when not given).
 */
export const tasksFor = (query: {
  readonly assignee?: string | undefined
  readonly open?: boolean | undefined
  readonly projectId?: string | undefined
  readonly boardId?: string | undefined
  readonly updatedFrom?: Date | undefined
  readonly updatedTo?: Date | undefined
  readonly limit?: number | undefined
}) =>
  Effect.gen(function* () {
    const limit = query.limit ?? 50
    if (!Number.isInteger(limit) || limit < 1 || limit > TASK_LIST_MAX) {
      return yield* invalid(`limit is 1 to ${TASK_LIST_MAX}`, "limit")
    }
    for (const [field, date] of [
      ["updatedFrom", query.updatedFrom],
      ["updatedTo", query.updatedTo],
    ] as const) {
      if (date !== undefined && Number.isNaN(date.getTime())) {
        return yield* invalid(`${field} is not a date`, field)
      }
    }
    // An id that is not one matches nothing, as a missing one would.
    if (
      (query.assignee !== undefined && !Schema.is(UserId)(query.assignee)) ||
      (query.projectId !== undefined && !Schema.is(ProjectId)(query.projectId)) ||
      (query.boardId !== undefined && !Schema.is(BoardId)(query.boardId))
    ) {
      return []
    }
    const rows = yield* taskRows({
      ...(query.assignee === undefined ? {} : { assigneeId: query.assignee as UserId }),
      ...(query.open === true ? { open: true as const } : {}),
      ...(query.projectId === undefined ? {} : { projectId: query.projectId as ProjectId }),
      ...(query.boardId === undefined ? {} : { boardId: query.boardId as BoardId }),
      ...(query.updatedFrom === undefined ? {} : { updatedFrom: query.updatedFrom }),
      ...(query.updatedTo === undefined ? {} : { updatedTo: query.updatedTo }),
    })
    return yield* summariesOf(
      rows
        .toSorted((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime() || (a.id < b.id ? -1 : 1))
        .slice(0, limit),
    )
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
  storedRichDoc(value, "text", "doc", previous ?? undefined, { parentId: null, projectId: null })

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
          wipLimit: column.wipLimit,
          taskCount: column.taskCount,
        }))
  })

/**
 * A task by its ref (`engineering#142`, any case; an old slug of a project the actor may see
 * leads there too) among the projects the actor sees.
 */
export const findTaskByRef = (ref: string) =>
  Effect.gen(function* () {
    const parsed = parseTaskRef(ref.trim())
    if (parsed === null) return null
    const project = yield* orNull(projectAt(parsed.slug))
    if (project === null) return null
    const detail = yield* orNull(taskByNumber(project.projectId, parsed.number))
    return detail === null ? null : taskSummary(detail)
  })

/** A task's description as the acting person wrote it, links resolved from `placementFrom`. */
const description = (markdown: string | undefined, placementFrom: string) =>
  markdown === undefined
    ? Effect.succeed({})
    : Effect.gen(function* () {
        const json = yield* writtenMarkdown(
          markdown,
          "markdown",
          "doc",
          yield* placementOf(placementFrom),
        )
        return { description: json }
      })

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
      ...(yield* description(input.markdown, boardId)),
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
      ...(yield* description(patch.markdown, id)),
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
    const id = yield* idOf(TaskId, taskId, "taskId")
    const comment = yield* createComment.execute({
      taskId: id,
      body: yield* writtenMarkdown(markdown, "markdown", "doc", yield* placementOf(id)),
    })
    return { id: comment.id as string }
  })

/** Links two tasks (`blocks`, `relates` or `duplicates`), as the task panel does. */
export const linkTaskFor = (taskId: string, targetId: string, kind: string) =>
  Effect.gen(function* () {
    if (!Schema.is(RelationKind)(kind)) {
      return yield* invalid("kind is blocks, relates or duplicates", "kind")
    }
    yield* linkTask.execute({
      taskId: yield* idOf(TaskId, taskId, "taskId"),
      targetId: yield* idOf(TaskId, targetId, "targetId"),
      kind,
    })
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

/**
 * A doc's content as the actor may read it: Markdown (links to what they may not read keep their
 * place and lose their title), its plain text, and a fingerprint of the stored content that
 * `editDocFor` compares to refuse an edit of a doc changed since.
 */
export const docContentFor = (docId: string) =>
  Effect.gen(function* () {
    if (!Schema.is(DocId)(docId)) return null
    const doc = yield* orNull(getDoc(docId))
    if (doc === null) return null
    const stored = yield* (yield* DocsReads).findDocContent(docId)
    if (stored === undefined) return null
    const masked = (yield* maskRichText(stored.content)) as Parameters<typeof jsonToMarkdown>[0]
    return {
      id: doc.id as string,
      title: doc.title,
      markdown: jsonToMarkdown(masked),
      text: jsonToText(masked),
      contentHash: contentFingerprint(stored.content),
      author: stored.author as string | null,
    }
  })

/**
 * Replaces a doc's content with Markdown the actor wrote, its links resolved among what they may
 * see from the doc's place, as the doc's own history records an AI edit. With `baseContentHash`
 * (from `docContentFor`), a doc changed since fails with a `Conflict`.
 */
export const editDocFor = (
  docId: string,
  input: { readonly markdown: string; readonly baseContentHash?: string | undefined },
) =>
  Effect.gen(function* () {
    const id = yield* idOf(DocId, docId, "docId")
    const json = yield* writtenMarkdown(input.markdown, "markdown", "doc", yield* loadDoc(id))
    yield* applyDocEdit.execute({
      docId: id,
      markdown: jsonToMarkdown(json, { mode: "lossless" }),
      ...(input.baseContentHash === undefined ? {} : { baseContentHash: input.baseContentHash }),
    })
    const doc = yield* getDoc(id)
    return docSummary(doc)
  })

/** A comment on a doc, on the passage `quote` when given; links resolved for the actor. */
export const commentOnDocFor = (
  docId: string,
  input: { readonly markdown: string; readonly quote?: string | undefined },
) =>
  Effect.gen(function* () {
    const id = yield* idOf(DocId, docId, "docId")
    const comment = yield* createDocComment.execute({
      docId: id,
      body: (yield* writtenMarkdown(
        input.markdown,
        "markdown",
        "doc",
        yield* loadDoc(id),
      )) as never,
      ...(input.quote === undefined
        ? {}
        : {
            anchor: {
              type: "doc",
              content: [{ type: "paragraph", content: [{ type: "text", text: input.quote }] }],
            } as never,
          }),
    })
    return { id: comment.id as string }
  })

/**
 * The paragraph (heading, list item…) of a doc the actor may read that holds `quote`, with a
 * fingerprint `editParagraphFor` pins to; `null` when the quote is not in a block with an id.
 */
export const paragraphFor = (docId: string, quote: string) =>
  Effect.gen(function* () {
    if (!Schema.is(DocId)(docId) || quote.length === 0) return null
    if ((yield* orNull(getDoc(docId))) === null) return null
    const stored = yield* (yield* DocsReads).findDocContent(docId)
    if (stored === undefined || !isJsonNode(stored.content)) return null
    const located = locateQuote(stored.content, quote)
    if (located === null) return null
    const masked = (yield* maskRichText(located.block)) as Parameters<typeof jsonToSharedText>[0]
    return {
      blockId: located.blockId,
      blockHash: blockFingerprint(located.block),
      text: jsonToSharedText(masked),
    }
  })

/**
 * Replaces the first `quote` with `replacement` inside exactly that paragraph, while it is
 * unchanged since `paragraphFor` read it; a `Conflict` otherwise, so the edit lands nowhere else.
 */
export const editParagraphFor = (
  docId: string,
  input: {
    readonly blockId: string
    readonly blockHash: string
    readonly quote: string
    readonly replacement: string
    readonly commentId?: string | undefined
  },
) =>
  Effect.gen(function* () {
    yield* applyUpkeepEdit.execute({
      docId: yield* idOf(DocId, docId, "docId"),
      blockId: input.blockId,
      blockHash: input.blockHash,
      quote: input.quote,
      replacement: input.replacement,
      ...(input.commentId === undefined
        ? {}
        : { commentId: yield* idOf(CommentId, input.commentId, "commentId") }),
    })
  })

/** The doc's unlinked mentions as the actor's side panel lists them; `null` when unreadable. */
export const unlinkedMentionsFor = (docId: string) =>
  Schema.is(DocId)(docId) ? orNull(unlinkedMentions(docId)) : Effect.succeed(null)

/** Links the first unlinked mention of `docId` in `sourceId`, as the side panel's Link does. */
export const linkMentionFor = (docId: string, sourceId: string) =>
  Effect.gen(function* () {
    yield* linkUnlinkedMention.execute({
      docId: yield* idOf(DocId, docId, "docId"),
      sourceId: yield* idOf(DocId, sourceId, "sourceId"),
    })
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
    const id = yield* idOf(ChannelId, channelId, "channelId")
    const message = yield* postMessage.execute({
      channelId: id,
      body: yield* writtenMarkdown(markdown, "markdown", "message", yield* placementOf(id)),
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
    const id = yield* idOf(MessageId, messageId, "messageId")
    const row = yield* orNull(visibleMessageRow(id))
    yield* editMessage.execute({
      messageId: id,
      body: yield* writtenMarkdown(
        markdown,
        "markdown",
        "message",
        yield* placementOf((row?.channelId as string | undefined) ?? id),
      ),
    })
  })

/** The most messages one `recentMessagesFor` call answers. */
const RECENT_MESSAGES_MAX = 100

/**
 * The latest live messages of a channel the person may read, oldest first, with their authors'
 * names and plain text; with `threadRootId`, the thread's root and its latest replies. `null`
 * when they may not read the channel, or the thread is not in it.
 */
export const recentMessagesFor = (
  userId: string,
  channelId: string,
  limit: number,
  threadRootId?: string,
) =>
  Effect.gen(function* () {
    if (!Number.isInteger(limit) || limit < 1 || limit > RECENT_MESSAGES_MAX) {
      return yield* invalid(`limit is 1 to ${RECENT_MESSAGES_MAX}`, "limit")
    }
    if (!Schema.is(ChannelId)(channelId) || !Schema.is(UserId)(userId)) return null
    let messages: ReadonlyArray<Message>
    if (threadRootId === undefined) {
      const page = yield* orNull(messagePage(channelId, { limit }, userId))
      if (page === null) return null
      messages = page.messages
    } else {
      if (!Schema.is(MessageId)(threadRootId)) return null
      const thread = yield* orNull(
        threadView(threadRootId, { limit: Math.max(1, limit - 1) }, userId),
      )
      if (thread === null || thread.root.channelId !== channelId) return null
      messages = [thread.root, ...thread.replies.messages]
    }
    return messages
      .filter((message) => message.bodyText.trim().length > 0)
      .map((message) => ({
        id: message.id as string,
        authorId: message.author.id as string,
        authorName: message.author.name,
        text: message.bodyText,
        createdAt: message.createdAt,
      }))
  })

// --- Projects, files, references, tags -------------------------------------------------------

const toComponentProjects = (projects: ReadonlyArray<ProjectSummary>) =>
  projects
    .filter((project) => !project.metadataOnly)
    .map((project) => ({
      id: project.id as string,
      slug: project.slug as string,
      name: project.name as string,
      archived: project.status === "archived",
      defaultBoardId: project.defaultBoardId as string | null,
    }))

export const listProjectsFor = Effect.map(sidebarProjects(), toComponentProjects)

/** One project as `listProjectsFor` gives it; `null` where the person may not see it. */
export const getProjectFor = (projectId: string) =>
  Effect.gen(function* () {
    if (!Schema.is(ProjectId)(projectId)) return null
    const authz = yield* Authz
    if (!(yield* authz.can("project.read", projectId as string as EntityId))) return null
    return toComponentProjects(yield* projectSummaries([projectId]))[0] ?? null
  })

/**
 * A project's channel: its first public channel, while the person may read the project and that
 * channel; `null` otherwise.
 */
export const projectChannelFor = (userId: string, projectId: string) =>
  Effect.gen(function* () {
    if (!Schema.is(UserId)(userId) || !Schema.is(ProjectId)(projectId)) return null
    const data = yield* ComponentData
    const channelId = yield* data.projectChannel(projectId)
    if (channelId === undefined) return null
    const readable = yield* data.readable(userId, [projectId as string as EntityId, channelId])
    return readable.length === 2 ? (channelId as string) : null
  })

/** The ids a component passed that are ids at all; the others can never be readable. */
const entityIds = (ids: ReadonlyArray<string>) => ids.filter(Schema.is(EntityId))

export const readableItems = (userId: string, ids: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    if (!Schema.is(UserId)(userId)) return []
    const data = yield* ComponentData
    return (yield* data.readable(userId, entityIds(ids))) as ReadonlyArray<string>
  })

/** At most this many ids per `sharedWithReadersOf` call. */
const SHARED_MAX = 200

/**
 * The ids among `ids` that every person who may read `itemId` may read too: what a text posted in
 * it (a digest in a channel) may draw on without showing anyone what they could not read.
 */
export const sharedWithReadersOf = (itemId: string, ids: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    if (ids.length > SHARED_MAX) return yield* invalid(`At most ${SHARED_MAX} ids`, "itemIds")
    if (!Schema.is(EntityId)(itemId)) return []
    const data = yield* ComponentData
    let allowed = entityIds(ids)
    for (const reader of yield* data.readers(itemId)) {
      if (allowed.length === 0) break
      const readable = new Set<string>(yield* data.readable(reader, allowed))
      allowed = allowed.filter((id) => readable.has(id))
    }
    return [...new Set(allowed)] as ReadonlyArray<string>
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
    const rows = yield* (yield* ComponentData).itemTexts(entityIds(ids))
    // The stored JSON never leaves: a doc's sections are cut from it as shared text.
    return rows.map(
      ({
        docContent,
        ...row
      }): Omit<ItemTextRow, "docContent"> & { readonly sections?: ReadonlyArray<DocSection> } =>
        row.type === "doc" ? { ...row, sections: docSections(docContent) } : row,
    )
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

/** At most this many ids per `describe` and `references.page` call, and items per `list` page. */
const ITEMS_MAX = 5000
/** At most this many references per `references.page` page. */
const REFERENCES_PAGE_MAX = 50_000
/** At most this many types per `list`, and tag paths per `tags.items`. */
const NAMES_MAX = 100

/** The registered item types that are not hidden: core's, and those of components that run. */
export const visibleItemTypes = Effect.flatMap(Effect.service(ItemTypeStore), (store) =>
  store.visibleTypes(),
)

/**
 * Listed rows with where each opens, by their types' resolvers, as `userId` may read them: a
 * project's slug only for who may see the project. Nothing for someone who is no active member.
 */
const described = (userId: UserId, rows: ReadonlyArray<ListedItemRow>) =>
  Effect.gen(function* () {
    if (rows.length === 0) return []
    const role = yield* (yield* Authz).workspaceRole(userId)
    if (role === null) return []
    const routes = yield* itemRoutes(rows).pipe(
      Effect.provideService(CurrentActor, { _tag: "user", userId, role }),
    )
    return rows.map((row) => {
      const route = routes.get(row.id)
      return {
        id: row.id as string,
        type: row.type,
        title: route?.title ?? row.title,
        parentId: row.parentId as string | null,
        projectId: row.projectId as string | null,
        href: route?.href ?? null,
        startsAt: route?.startsAt ?? null,
        updatedAt: row.updatedAt,
      }
    })
  })

/** A page's cursor: the last item's change time and id, as `list` hands it back. */
const listCursor = (row: ListedItemRow) => `${row.updatedAt.toISOString()}_${row.id}`

const readListCursor = (cursor: string) => {
  const [at, id] = cursor.split("_")
  const updatedAt = new Date(at ?? "")
  return Number.isNaN(updatedAt.getTime()) || !Schema.is(EntityId)(id)
    ? Effect.fail(invalid("after is not a cursor list returned", "after"))
    : Effect.succeed({ updatedAt, id })
}

const pageLimit = (limit: number | undefined, fallback: number, max: number) =>
  limit === undefined
    ? Effect.succeed(fallback)
    : Number.isInteger(limit) && limit >= 1 && limit <= max
      ? Effect.succeed(limit)
      : Effect.fail(invalid(`limit is 1 to ${max}`, "limit"))

const optionalDate = (value: Date | undefined, field: string) =>
  value === undefined
    ? Effect.succeed(null)
    : value instanceof Date && !Number.isNaN(value.getTime())
      ? Effect.succeed(value)
      : Effect.fail(invalid(`${field} is not a date`, field))

/** What `host.items.list` takes. */
export interface ItemListInput {
  readonly types: ReadonlyArray<string>
  readonly projectId?: string
  readonly under?: string
  readonly tag?: string
  readonly updatedFrom?: Date
  readonly updatedTo?: Date
  readonly after?: string | null
  readonly limit?: number
}

/**
 * Live items the person may read that match every condition, most recently changed first, a page
 * at a time: what a component's own overview of core's and other components' items starts from.
 */
export const itemList = (userId: string, input: ItemListInput) =>
  Effect.gen(function* () {
    if (input.types.length === 0 || input.types.length > NAMES_MAX) {
      return yield* invalid(`types holds 1 to ${NAMES_MAX} types`, "types")
    }
    const limit = yield* pageLimit(input.limit, 500, ITEMS_MAX)
    const projectId =
      input.projectId === undefined ? null : yield* idOf(ProjectId, input.projectId, "projectId")
    const under = input.under === undefined ? null : yield* idOf(EntityId, input.under, "under")
    const after =
      input.after === undefined || input.after === null ? null : yield* readListCursor(input.after)
    const updatedFrom = yield* optionalDate(input.updatedFrom, "updatedFrom")
    const updatedTo = yield* optionalDate(input.updatedTo, "updatedTo")
    const tag = input.tag?.trim().replace(/^#/, "").toLowerCase() ?? ""
    if (!Schema.is(UserId)(userId)) return { items: [], next: null }
    const rows = yield* (yield* ComponentData).listItems(userId, {
      types: [...new Set(input.types)],
      projectId,
      under,
      tag: tag === "" ? null : tag,
      updatedFrom,
      updatedTo,
      after,
      limit: limit + 1,
    })
    const page = rows.slice(0, limit)
    const last = page.at(-1)
    return {
      items: yield* described(userId, page),
      next: rows.length > limit && last !== undefined ? listCursor(last) : null,
    }
  })

/** The live items among `ids` the person may read, with where each opens. */
export const itemDescriptions = (userId: string, ids: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    if (ids.length > ITEMS_MAX) return yield* invalid(`At most ${ITEMS_MAX} ids`, "itemIds")
    if (!Schema.is(UserId)(userId)) return []
    const asked = [...new Set(entityIds(ids))]
    return yield* described(userId, yield* (yield* ComponentData).describeItems(userId, asked))
  })

const referenceCursor = (row: ItemLinkRow) => `${row.sourceId}_${row.targetId}_${row.kind}`

const readReferenceCursor = (cursor: string) => {
  const [sourceId, targetId, ...kind] = cursor.split("_")
  return Schema.is(EntityId)(sourceId) && Schema.is(EntityId)(targetId) && kind.length > 0
    ? Effect.succeed({ sourceId, targetId, kind: kind.join("_") })
    : Effect.fail(invalid("after is not a cursor references.page returned", "after"))
}

/**
 * References between items from or to any of `ids` (both ends among them with `among`), both ends
 * live and readable by the person, once per source, target and kind, a page at a time.
 */
export const itemReferencePage = (
  userId: string,
  input: {
    readonly itemIds: ReadonlyArray<string>
    readonly among?: boolean
    readonly after?: string | null
    readonly limit?: number
  },
) =>
  Effect.gen(function* () {
    if (input.itemIds.length > ITEMS_MAX) {
      return yield* invalid(`At most ${ITEMS_MAX} ids`, "itemIds")
    }
    const limit = yield* pageLimit(input.limit, 10_000, REFERENCES_PAGE_MAX)
    const after =
      input.after === undefined || input.after === null
        ? null
        : yield* readReferenceCursor(input.after)
    if (!Schema.is(UserId)(userId)) return { references: [], next: null }
    if (input.among !== undefined && typeof input.among !== "boolean") {
      return yield* invalid("among is true or false", "among")
    }
    const rows = yield* (yield* ComponentData).referencePage(
      userId,
      [...new Set(entityIds(input.itemIds))],
      input.among === true,
      after,
      limit + 1,
    )
    if (rows.length <= limit) return { references: rows, next: null }
    const page = rows.slice(0, limit)
    return { references: page, next: referenceCursor(page[limit - 1] as ItemLinkRow) }
  })

/** Live items the person may read carrying exactly one of `paths`, most recently changed first. */
export const taggedItems = (userId: string, paths: ReadonlyArray<string>, limit: number) =>
  Effect.gen(function* () {
    if (paths.length > NAMES_MAX) return yield* invalid(`At most ${NAMES_MAX} paths`, "paths")
    const max = yield* pageLimit(limit, limit, ITEMS_MAX)
    if (!Schema.is(UserId)(userId)) return []
    const found = yield* (yield* ComponentData).taggedItems(
      userId,
      [...new Set(paths.map((path) => path.trim().replace(/^#/, "").toLowerCase()))],
      max,
    )
    return found.map((row) => ({ itemId: row.itemId as string, path: row.path }))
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
