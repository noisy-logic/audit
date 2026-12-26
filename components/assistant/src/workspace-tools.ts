/**
 * The assistant's own tools over core's services: search, tasks, docs and messages as the person
 * sees them, and proposals to create tasks and docs, comment and post, made once the person
 * accepts. They have the shape every other component's tools have (`AssistantToolProvider`).
 */
import type { Person, ServerHost } from "@audit/component-sdk/server"
import { notFound, invalid } from "./http.ts"
import type { Retrieval } from "./retrieval.ts"
import type { AssistantToolAnswer, AssistantToolInfo, AssistantToolProvider } from "./tools.ts"

const MAX_TEXT = 12_000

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
    name: "get_task",
    description: "Read a task by its key (such as ENG-142): its title, state and description.",
    input: object({ key: STRING }, ["key"]),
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
    description: "Return the user's name, workspace role and language.",
    input: object({}, []),
    mode: "read",
  },
  {
    name: "list_projects",
    description: "List the projects the user can see, with their keys and default boards.",
    input: object({}, []),
    mode: "read",
  },
  {
    name: "create_task",
    description:
      "Propose creating a task on a board the user can see. The description is Markdown.",
    input: object({ boardId: STRING, title: STRING, description: STRING }, ["boardId", "title"]),
    mode: "propose",
  },
  {
    name: "add_comment",
    description: "Propose adding a comment (Markdown) to a task, by the task's key.",
    input: object({ key: STRING, markdown: STRING }, ["key", "markdown"]),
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
    name: "draft_message",
    description: "Propose posting a message (Markdown) to a channel the user can read.",
    input: object({ channelId: STRING, markdown: STRING }, ["channelId", "markdown"]),
    mode: "propose",
  },
]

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

  const taskByKey = async (userId: string, key: string) => {
    const task = await host.tasks.findByKey(userId, key)
    if (task === null) throw notFound()
    return task
  }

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
      case "get_task": {
        const task = await taskByKey(userId, text(input, "key", 40))
        const read = await readText(userId, task.id)
        return result(
          {
            key: task.key,
            title: task.title,
            done: task.done,
            dueAt: task.dueAt,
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
        return result({ name: me.name, role: me.role, locale: me.locale }, [])
      }
      case "list_projects": {
        const projects = (await host.projects.list(userId)).filter((project) => !project.archived)
        return result(
          projects.map((project) => ({
            projectId: project.id,
            key: project.key,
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
      case "add_comment": {
        const task = await taskByKey(userId, text(input, "key", 40))
        const markdown = text(input, "markdown", MAX_TEXT)
        return {
          kind: "proposal",
          summary: `Comment on ${task.key}`,
          fields: [
            { label: "Task", value: `${task.key} ${task.title}` },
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
        })
        return { output: { taskId: task.id, key: task.key, title: task.title }, itemIds: [task.id] }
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
