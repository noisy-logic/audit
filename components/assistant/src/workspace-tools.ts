/**
 * The assistant's own tools over core's services: search, tasks, docs and messages as the person
 * sees them, and proposals to create, change, move, assign and link tasks, create and rewrite
 * docs, comment and post, made once the person accepts. Task changes are made as the assistant
 * for the person; rewriting a doc is the person's own act once they accept it. They have the shape
 * every other component's tools have (`AssistantToolProvider`).
 */
import { shortTaskRef } from "@audit/component-sdk/refs"
import type { Person, ServerHost, TaskRelation, TaskSummary } from "@audit/component-sdk/server"
import { isUuid } from "./config.ts"
import { notFound, invalid } from "./http.ts"
import type { Retrieval } from "./retrieval.ts"
import type { AssistantToolAnswer, AssistantToolInfo, AssistantToolProvider } from "./tools.ts"

const MAX_TEXT = 12_000

/**
 * How a task is named to the model and in a preview: its ref (`engineering#142`), or `#142` when the
 * person may read the task but not see its project.
 */
export const taskName = (task: Pick<TaskSummary, "ref" | "number">): string =>
  task.ref ?? shortTaskRef(task.number)

const fieldsOf = (input: unknown): Record<string, unknown> =>
  typeof input === "object" && input !== null ? (input as Record<string, unknown>) : {}

const text = (input: unknown, field: string, max = 300): string => {
  const value = fieldsOf(input)[field]
  if (typeof value !== "string" || value.trim() === "") throw invalid(`${field} is required`)
  if (value.length > max) throw invalid(`${field} is longer than ${max} characters`)
  return value
}

const optionalText = (input: unknown, field: string, max: number): string | undefined => {
  const value = fieldsOf(input)[field]
  if (value === undefined || value === null || value === "") return undefined
  if (typeof value !== "string") throw invalid(`${field} must be text`)
  if (value.length > max) throw invalid(`${field} is longer than ${max} characters`)
  return value
}

const RELATIONS: ReadonlyArray<TaskRelation> = ["blocks", "relates", "duplicates"]

/** How every text a proposing tool takes is written; the host resolves the links. */
const MARKDOWN_NOTE =
  "Text is Markdown; link workspace items as [[Doc title]], [[Doc title#Heading]], [[project/Doc title]], engineering#142 for a task, [[@Person]] or [[~channel]]."

const object = (
  properties: Readonly<Record<string, unknown>>,
  required: ReadonlyArray<string>,
): AssistantToolInfo["input"] => ({ type: "object", properties, required })

const STRING = { type: "string" }

export const WORKSPACE_TOOLS: ReadonlyArray<AssistantToolInfo> = [
  {
    name: "search_workspace",
    description:
      "Search docs, tasks, messages and other items the user can read, by meaning and by words. Returns passages with a `cite` to copy when you use them.",
    input: object({ query: STRING }, ["query"]),
    mode: "read",
  },
  {
    name: "my_tasks",
    description: "List the open tasks assigned to the user, soonest due first.",
    input: object({}, []),
    mode: "read",
  },
  {
    name: "get_task",
    description:
      "Read a task by its ref (such as engineering#142): its title, state, description and its board's columns.",
    input: object({ ref: STRING }, ["ref"]),
    mode: "read",
  },
  {
    name: "get_item",
    description:
      "Read an item the user can see (a doc, a task, a thread) by its id: its title and text.",
    input: object({ itemId: STRING }, ["itemId"]),
    mode: "read",
  },
  {
    name: "whoami",
    description: "Return the user's id, name, workspace role and language.",
    input: object({}, []),
    mode: "read",
  },
  {
    name: "list_projects",
    description:
      "List the projects the user can see, with their slugs (the name in a task's ref, engineering in engineering#142) and default boards.",
    input: object({}, []),
    mode: "read",
  },
  {
    name: "create_task",
    description: `Propose creating a task on a board the user can see. Needs a person's approval. ${MARKDOWN_NOTE}`,
    input: object({ boardId: STRING, title: STRING, description: STRING }, ["boardId", "title"]),
    mode: "propose",
  },
  {
    name: "update_task",
    description: `Propose changing a task's title or description, by its ref. ${MARKDOWN_NOTE}`,
    input: object({ ref: STRING, title: STRING, description: STRING }, ["ref"]),
    mode: "propose",
  },
  {
    name: "move_task",
    description:
      "Propose moving a task to another column of its board, by the task's ref and the column's id or name.",
    input: object({ ref: STRING, column: STRING }, ["ref", "column"]),
    mode: "propose",
  },
  {
    name: "assign_task",
    description:
      "Propose assigning a task to people, by the task's ref and the people's ids; an empty list unassigns it.",
    input: object({ ref: STRING, assignees: { type: "array", items: STRING } }, [
      "ref",
      "assignees",
    ]),
    mode: "propose",
  },
  {
    name: "link_entities",
    description:
      "Link two tasks by their refs: blocks, relates or duplicates. Low-risk: runs without approval if the user allows it.",
    input: object(
      { ref: STRING, targetRef: STRING, kind: { type: "string", enum: [...RELATIONS] } },
      ["ref", "targetRef", "kind"],
    ),
    mode: "propose",
    autoApprovable: true,
  },
  {
    name: "add_comment",
    description: "Propose adding a comment (Markdown) to a task, by the task's ref.",
    input: object({ ref: STRING, markdown: STRING }, ["ref", "markdown"]),
    mode: "propose",
  },
  {
    name: "create_doc",
    description:
      "Propose creating a doc (Markdown) under a parent the user can see: a project, a folder or the workspace space.",
    input: object({ parentId: STRING, title: STRING, markdown: STRING }, ["parentId", "title"]),
    mode: "propose",
  },
  {
    name: "propose_doc_edit",
    description: `Propose replacing a document's content with the given Markdown. Shows a text diff; nothing changes until approved. ${MARKDOWN_NOTE}`,
    input: object({ docId: STRING, markdown: STRING }, ["docId", "markdown"]),
    mode: "propose",
    // It rewrites what people wrote: the person makes it, once they accept it.
    acceptedAs: "person",
  },
  {
    name: "draft_message",
    description: `Post a message to a channel the user can read. Always needs the user's approval. ${MARKDOWN_NOTE}`,
    input: object({ channelId: STRING, markdown: STRING }, ["channelId", "markdown"]),
    mode: "propose",
  },
]

/** Soonest due first, undated last; among the same, the most recently changed. */
const byDue = (a: TaskSummary, b: TaskSummary) =>
  (a.dueAt?.getTime() ?? Number.POSITIVE_INFINITY) -
    (b.dueAt?.getTime() ?? Number.POSITIVE_INFINITY) ||
  b.updatedAt.getTime() - a.updatedAt.getTime()

const result = (output: unknown, itemIds: ReadonlyArray<string>): AssistantToolAnswer => ({
  kind: "result",
  output,
  itemIds,
})

export const workspaceTools = (host: ServerHost, retrieval: Retrieval): AssistantToolProvider => {
  /** An item's text as the person may read it, cut to a size the model can take. */
  const readText = async (userId: string, itemId: string) => {
    const [item] = await host.items.textFor(userId, [itemId])
    if (item === undefined) throw notFound()
    const replies = item.replies.map((reply) => reply.text).join("\n\n")
    return {
      itemId: item.id,
      type: item.type,
      title: item.title,
      text: [item.text, replies]
        .filter((part) => part !== "")
        .join("\n\n")
        .slice(0, MAX_TEXT),
    }
  }

  const taskByRef = async (userId: string, ref: string) => {
    const task = await host.tasks.findByRef(userId, ref)
    if (task === null) throw notFound()
    return task
  }

  /** A column of the task's board by its id or its name, as the person sees the board. */
  const columnOf = async (userId: string, task: TaskSummary, wanted: string) => {
    const columns = (await host.tasks.columns(userId, task.boardId)) ?? []
    const column =
      columns.find((one) => one.id === wanted) ??
      columns.find((one) => one.name.toLowerCase() === wanted.trim().toLowerCase())
    if (column === undefined) throw invalid("Unknown column")
    return column
  }

  /** People by id, named as the workspace shows them; an unknown one is refused. */
  const peopleNamed = async (ids: ReadonlyArray<string>) =>
    Promise.all(
      ids.map(async (id) => {
        const found = isUuid(id) ? await host.people.get(id) : null
        if (found === null) throw invalid("Unknown person")
        return found.name
      }),
    )

  const run = async (
    name: string,
    person: Person,
    input: unknown,
  ): Promise<AssistantToolAnswer> => {
    const userId = person.userId
    switch (name) {
      case "search_workspace": {
        const hits = await retrieval.search(userId, text(input, "query", 500), 8)
        return result(
          hits,
          hits.map((hit) => hit.itemId),
        )
      }
      case "my_tasks": {
        const tasks = (await host.tasks.list(userId, { assignee: userId, open: true })).toSorted(
          byDue,
        )
        return result(
          tasks.map((task) => ({
            ref: task.ref,
            title: task.title,
            priority: task.priority,
            dueAt: task.dueAt,
          })),
          tasks.map((task) => task.id),
        )
      }
      case "get_task": {
        const task = await taskByRef(userId, text(input, "ref", 80))
        const read = await readText(userId, task.id)
        const columns = (await host.tasks.columns(userId, task.boardId)) ?? []
        return result(
          {
            ref: task.ref,
            title: task.title,
            done: task.done,
            priority: task.priority,
            dueAt: task.dueAt,
            assignees: task.assignees,
            column: columns.find((column) => column.id === task.columnId)?.name ?? null,
            columns: columns.map((column) => ({ columnId: column.id, name: column.name })),
            description: read.text,
          },
          [task.id],
        )
      }
      case "get_item": {
        const read = await readText(userId, text(input, "itemId", 64))
        return result(read, [read.itemId])
      }
      case "whoami": {
        const me = await host.people.get(userId)
        if (me === null) throw notFound()
        return result({ userId: me.id, name: me.name, role: me.role, locale: me.locale }, [])
      }
      case "list_projects": {
        const projects = (await host.projects.list(userId)).filter((project) => !project.archived)
        return result(
          projects.map((project) => ({
            projectId: project.id,
            slug: project.slug,
            name: project.name,
            boardId: project.defaultBoardId,
          })),
          projects.map((project) => project.id),
        )
      }
      case "create_task": {
        const boardId = text(input, "boardId", 64)
        const board = await host.items.get(userId, boardId)
        if (board === null || board.type !== "board") throw notFound()
        const title = text(input, "title")
        const description = optionalText(input, "description", MAX_TEXT)
        return {
          kind: "proposal",
          summary: `Create task "${title}"`,
          fields: [
            { label: "Board", value: board.title },
            { label: "Title", value: title },
            ...(description === undefined ? [] : [{ label: "Description", value: description }]),
          ],
          input: { boardId, title, ...(description === undefined ? {} : { description }) },
          itemIds: [boardId],
        }
      }
      case "update_task": {
        const task = await taskByRef(userId, text(input, "ref", 80))
        const title = optionalText(input, "title", 300)
        const description = optionalText(input, "description", MAX_TEXT)
        if (title === undefined && description === undefined) {
          throw invalid("Give a title or a description")
        }
        return {
          kind: "proposal",
          summary: `Update task ${taskName(task)} ${task.title}`,
          fields: [
            { label: "Task", value: `${taskName(task)} ${task.title}` },
            ...(title === undefined ? [] : [{ label: "Title", value: title }]),
            ...(description === undefined ? [] : [{ label: "Description", value: description }]),
          ],
          input: {
            taskId: task.id,
            ...(title === undefined ? {} : { title }),
            ...(description === undefined ? {} : { description }),
          },
          itemIds: [task.id],
        }
      }
      case "move_task": {
        const task = await taskByRef(userId, text(input, "ref", 80))
        const column = await columnOf(userId, task, text(input, "column", 300))
        return {
          kind: "proposal",
          summary: `Move task ${taskName(task)} ${task.title} to ${column.name}`,
          fields: [
            { label: "Task", value: `${taskName(task)} ${task.title}` },
            { label: "Column", value: column.name },
          ],
          input: { taskId: task.id, columnId: column.id },
          itemIds: [task.id],
        }
      }
      case "assign_task": {
        const task = await taskByRef(userId, text(input, "ref", 80))
        const raw = fieldsOf(input).assignees
        if (!Array.isArray(raw) || raw.length > 20 || !raw.every((id) => typeof id === "string")) {
          throw invalid("assignees is a list of up to 20 people's ids")
        }
        const assignees = [...new Set(raw as ReadonlyArray<string>)]
        const names = await peopleNamed(assignees)
        return {
          kind: "proposal",
          summary: `Assign task ${taskName(task)} ${task.title}`,
          fields: [
            { label: "Task", value: `${taskName(task)} ${task.title}` },
            { label: "Assignees", value: names.length === 0 ? "Nobody" : names.join(", ") },
          ],
          input: { taskId: task.id, assignees },
          itemIds: [task.id],
        }
      }
      case "link_entities": {
        const task = await taskByRef(userId, text(input, "ref", 80))
        const target = await taskByRef(userId, text(input, "targetRef", 80))
        const kind = text(input, "kind", 20)
        if (!(RELATIONS as ReadonlyArray<string>).includes(kind)) {
          throw invalid("kind is blocks, relates or duplicates")
        }
        return {
          kind: "proposal",
          summary: `Link tasks (${kind})`,
          fields: [
            { label: "Task", value: `${taskName(task)} ${task.title}` },
            { label: "Kind", value: kind },
            { label: "Related task", value: `${taskName(target)} ${target.title}` },
          ],
          input: { taskId: task.id, targetId: target.id, kind },
          itemIds: [task.id, target.id],
        }
      }
      case "propose_doc_edit": {
        const docId = text(input, "docId", 64)
        const doc = isUuid(docId) ? await host.docs.content(userId, docId) : null
        if (doc === null) throw notFound()
        const markdown = fieldsOf(input).markdown
        if (typeof markdown !== "string" || markdown.length > 2_000_000) {
          throw invalid("markdown is the new content, at most 2,000,000 characters")
        }
        return {
          kind: "proposal",
          summary: `Replace the content of "${doc.title}"`,
          fields: [{ label: "Document", value: doc.title }],
          // The doc's text as the person may read it, as the diff's before.
          diff: { before: doc.markdown, after: markdown },
          // Accepting refuses the edit once the doc changed since.
          input: { docId, markdown, baseContentHash: doc.contentHash },
          itemIds: [docId],
        }
      }
      case "add_comment": {
        const task = await taskByRef(userId, text(input, "ref", 80))
        const markdown = text(input, "markdown", MAX_TEXT)
        return {
          kind: "proposal",
          summary: `Comment on ${taskName(task)}`,
          fields: [
            { label: "Task", value: `${taskName(task)} ${task.title}` },
            { label: "Comment", value: markdown },
          ],
          input: { taskId: task.id, markdown },
          itemIds: [task.id],
        }
      }
      case "create_doc": {
        const parentId = text(input, "parentId", 64)
        const parent = await host.items.get(userId, parentId)
        if (parent === null) throw notFound()
        const title = text(input, "title")
        const markdown = optionalText(input, "markdown", 100_000) ?? ""
        return {
          kind: "proposal",
          summary: `Create doc "${title}"`,
          fields: [
            { label: "In", value: parent.title },
            { label: "Title", value: title },
          ],
          input: { parentId, title, markdown },
          itemIds: [parentId],
        }
      }
      case "draft_message": {
        const channelId = text(input, "channelId", 64)
        const channel = await host.items.get(userId, channelId)
        if (channel === null || channel.type !== "channel") throw notFound()
        const markdown = text(input, "markdown", MAX_TEXT)
        return {
          kind: "proposal",
          summary: `Post in #${channel.title}`,
          fields: [
            { label: "Channel", value: channel.title },
            { label: "Message", value: markdown },
          ],
          input: { channelId, markdown },
          itemIds: [channelId],
        }
      }
      default:
        throw invalid(`There is no tool ${name}`)
    }
  }

  const apply: AssistantToolProvider["apply"] = async (name, person, input) => {
    const fields = fieldsOf(input)
    const value = (field: string) => String(fields[field] ?? "")
    switch (name) {
      case "create_task": {
        const task = await host.tasks.create(person, {
          boardId: value("boardId"),
          title: value("title"),
          ...(fields.description === undefined ? {} : { markdown: value("description") }),
          // A board action's subtask goes into its parent's column.
          ...(fields.columnId === undefined ? {} : { columnId: value("columnId") }),
        })
        return { output: { taskId: task.id, ref: task.ref, title: task.title }, itemIds: [task.id] }
      }
      case "update_task": {
        const task = await host.tasks.update(person, value("taskId"), {
          ...(fields.title === undefined ? {} : { title: value("title") }),
          ...(fields.description === undefined ? {} : { markdown: value("description") }),
        })
        return { output: { taskId: task.id, ref: task.ref, title: task.title }, itemIds: [task.id] }
      }
      case "move_task": {
        const task = await host.tasks.move(person, value("taskId"), value("columnId"))
        return { output: { taskId: task.id, ref: task.ref }, itemIds: [task.id] }
      }
      case "assign_task": {
        const assignees = Array.isArray(fields.assignees)
          ? fields.assignees.filter((id): id is string => typeof id === "string")
          : []
        const task = await host.tasks.update(person, value("taskId"), { assignees })
        return { output: { taskId: task.id, ref: task.ref }, itemIds: [task.id] }
      }
      case "link_entities": {
        await host.tasks.link(
          person,
          value("taskId"),
          value("targetId"),
          value("kind") as TaskRelation,
        )
        return { output: { linked: true }, itemIds: [value("taskId"), value("targetId")] }
      }
      case "propose_doc_edit": {
        const doc = await host.docs.edit(person, value("docId"), {
          markdown: value("markdown"),
          baseContentHash: value("baseContentHash"),
        })
        return { output: { docId: doc.id, title: doc.title }, itemIds: [doc.id] }
      }
      case "add_comment": {
        await host.tasks.comment(person, value("taskId"), value("markdown"))
        return { output: { commented: true }, itemIds: [value("taskId")] }
      }
      case "create_doc": {
        const doc = await host.docs.create(person, {
          parentId: value("parentId"),
          title: value("title"),
          markdown: value("markdown"),
        })
        return { output: { docId: doc.id, title: doc.title }, itemIds: [doc.id] }
      }
      case "draft_message": {
        const posted = await host.chat.post(person, value("channelId"), value("markdown"))
        return { output: { messageId: posted.messageId }, itemIds: [value("channelId")] }
      }
      default:
        throw invalid(`There is no proposal ${name}`)
    }
  }

  return { tools: async () => WORKSPACE_TOOLS, run, apply }
}

/** A doc-upkeep finding: an edit of the one paragraph holding its quote. */
export const UPKEEP_TOOL = "doc_upkeep"
/** One of a doc's unlinked mentions, turned into a link. */
export const LINK_MENTION = "link_mention"

/**
 * The proposals the assistant's own jobs and actions make, never offered to the model. Both
 * rewrite what people wrote, so the person makes them once they accept.
 */
const INTERNAL_TOOLS: ReadonlyArray<AssistantToolInfo> = [
  {
    name: UPKEEP_TOOL,
    description: "Update one paragraph of a doc that is out of date with a source it links to.",
    input: object({}, []),
    mode: "propose",
    acceptedAs: "person",
  },
  {
    name: LINK_MENTION,
    description: "Link a doc where another doc names it in plain text.",
    input: object({}, []),
    mode: "propose",
    acceptedAs: "person",
  },
]

export const internalTools = (host: ServerHost): AssistantToolProvider => ({
  tools: async () => INTERNAL_TOOLS,
  run: async (name) => {
    throw invalid(`There is no tool ${name}`)
  },
  apply: async (name, person, input) => {
    const fields = fieldsOf(input)
    const value = (field: string) => String(fields[field] ?? "")
    switch (name) {
      case UPKEEP_TOOL: {
        // Lands in that paragraph only while it is unchanged, and resolves the suggestion's comment.
        await host.docs.editParagraph(person, value("docId"), {
          blockId: value("blockId"),
          blockHash: value("blockHash"),
          quote: value("quote"),
          replacement: value("replacement"),
          ...(typeof fields.commentId === "string" ? { commentId: fields.commentId } : {}),
        })
        return { output: { docId: value("docId") }, itemIds: [value("docId")] }
      }
      case LINK_MENTION: {
        await host.docs.linkMention(person, value("docId"), value("sourceId"))
        return { output: { sourceId: value("sourceId") }, itemIds: [value("sourceId")] }
      }
      default:
        throw invalid(`There is no proposal ${name}`)
    }
  },
})
