/**
 * One-shot actions from the editor, chat and board: one model call over what the person may read,
 * as they read it. Rewriting, shortening, summarizing, translating and fixing a text, summarizing a
 * channel or drafting a reply, and summarizing a board are text only. Board triage, breaking a
 * task down and linking a doc's unlinked mentions store their suggestions as proposals in a new
 * conversation; nothing is made until the person accepts each. AI, the feature and the budget are
 * checked before any model call.
 */
import type { Person, ServerHost, TaskSummary } from "@audit/component-sdk/server"
import { GENERATIVE_UI_INSTRUCTIONS } from "@audit/genui/prompt"
import { Schema } from "effect"
import type { Access, Allowed } from "./access.ts"
import { type Conversations, plainAnswer } from "./conversations.ts"
import { generateFor, jsonOf } from "./generate.ts"
import { invalid, notFound } from "./http.ts"
import type { Models } from "./models.ts"
import type { Proposals } from "./proposals.ts"
import type { Toolbox } from "./toolbox.ts"
import { LINK_MENTION, taskName } from "./workspace-tools.ts"

const LOCALES = ["en", "pt-BR", "es"] as const

const LOCALE_NAMES: Readonly<Record<(typeof LOCALES)[number], string>> = {
  en: "English",
  "pt-BR": "Brazilian Portuguese",
  es: "Spanish",
}

const Id = Schema.String.check(Schema.isMaxLength(64))

export const ActionInput = Schema.Union([
  Schema.Struct({
    surface: Schema.Literal("editor"),
    action: Schema.Literals(["rewrite", "shorten", "summarize", "translate", "fix_grammar"]),
    // The doc the text is in, when it is one: it must be one the person reads.
    docId: Schema.optionalKey(Id),
    selection: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(20000))),
    targetLocale: Schema.optionalKey(Schema.Literals(LOCALES)),
  }),
  Schema.Struct({
    surface: Schema.Literal("editor"),
    action: Schema.Literal("link_mentions"),
    docId: Id,
  }),
  Schema.Struct({
    surface: Schema.Literal("chat"),
    action: Schema.Literals(["summarize_channel", "draft_reply"]),
    channelId: Id,
    // A thread of the channel: its root and replies are read instead of the channel.
    threadRootId: Schema.optionalKey(Id),
  }),
  Schema.Struct({
    surface: Schema.Literal("board"),
    action: Schema.Literals(["triage", "summarize_column"]),
    boardId: Id,
    // One column: only its tasks are read.
    columnId: Schema.optionalKey(Id),
  }),
  Schema.Struct({
    surface: Schema.Literal("board"),
    action: Schema.Literal("break_down"),
    // The task's own board when left out.
    boardId: Schema.optionalKey(Id),
    taskId: Id,
  }),
])
export type ActionInput = typeof ActionInput.Type

export interface ActionResult {
  /** The model's text; `null` when it had nothing to say or there was nothing to read. */
  readonly text: string | null
  /** Proposals the action stored, pending the person's acceptance. */
  readonly proposals: ReadonlyArray<string>
}

export interface Actions {
  /** Runs one action for the person of the request. */
  readonly run: (person: Person, locale: string, input: ActionInput) => Promise<ActionResult>
}

const CHAT_LIMIT = 40
const BOARD_CARD_LIMIT = 200

const system = (locale: string, task: string) =>
  `You are a workspace assistant. ${task} Answer in the user's interface language (${locale}) unless the task says otherwise. Return only the result, with no preface.`

const LINK_MENTIONS_TASK = `Each numbered passage comes from another document and names the document titled below in plain text. Keep the passages where the name means that document, not something else spelled the same. Respond with JSON only: {"summary": string, "keep": [number]}. The summary is one sentence.`
const TRIAGE_TASK = `Triage this board: point out blocked, overdue, unassigned or misplaced work. Suggest a move only where a task clearly belongs in another column. Respond with JSON only: {"summary": string, "suggestions": [{"type": "move", "taskId": string, "columnId": string}]}. Use only the ids in brackets.`
const BREAK_DOWN_TASK = `Break this task into two to eight concrete subtasks. Respond with JSON only: {"summary": string, "suggestions": [{"type": "subtask", "title": string, "description": string}]}. The summary is one sentence about the plan.`

const Suggestions = Schema.Struct({
  summary: Schema.String,
  suggestions: Schema.Array(
    Schema.Union([
      Schema.Struct({
        type: Schema.Literal("move"),
        taskId: Schema.String,
        columnId: Schema.String,
      }),
      Schema.Struct({
        type: Schema.Literal("subtask"),
        title: Schema.String,
        description: Schema.optionalKey(Schema.String),
      }),
    ]),
  ),
})

const MentionPicks = Schema.Struct({ summary: Schema.String, keep: Schema.Array(Schema.Int) })

/** Model output as suggestions, a code fence around it tolerated; otherwise its text alone. */
const suggestionsOf = (text: string): typeof Suggestions.Type => {
  const decoded = Schema.decodeUnknownOption(Suggestions)(jsonOf(text))
  return decoded._tag === "Some" ? decoded.value : { summary: text, suggestions: [] }
}

const NONE: ActionResult = { text: null, proposals: [] }

export const createActions = (deps: {
  readonly host: ServerHost
  readonly access: Access
  readonly models: Models
  readonly conversations: Conversations
  readonly proposals: Proposals
  readonly toolbox: Toolbox
}): Actions => {
  const { host, access, models, conversations, proposals, toolbox } = deps

  /**
   * One model call. `blocks`: the result is only read (a summary), so it may hold generated blocks
   * for a person who gets them; any other result is inserted, posted or parsed: plain Markdown.
   */
  const complete = async (
    userId: string,
    feature: "editor" | "chat" | "board",
    allowed: Allowed,
    instructions: string,
    user: string,
    blocks = false,
  ) => {
    const withBlocks = blocks && allowed.generativeUi
    const prompt = withBlocks ? `${instructions}\n\n${GENERATIVE_UI_INSTRUCTIONS}` : instructions
    const text = await generateFor({ access, models }, userId, feature, allowed, prompt, user)
    if (text === null) return null
    return withBlocks ? text : plainAnswer(text)
  }

  /**
   * The doc's unlinked mentions in docs the person may edit, checked by the model for ones that
   * mean something else, each proposed as a link the person makes once they accept it. Every
   * listed mention was found by the exact-name matcher: without a usable answer from the model,
   * all of them are offered.
   */
  const linkMentions = async (person: Person, locale: string, allowed: Allowed, docId: string) => {
    const userId = person.userId
    const doc = await host.docs.get(userId, docId)
    if (doc === null) throw notFound()
    const mentions = ((await host.docs.unlinkedMentions(userId, docId)) ?? []).filter(
      (mention) => mention.canLink,
    )
    if (mentions.length === 0) return NONE
    const raw =
      (await complete(
        userId,
        "editor",
        allowed,
        system(locale, LINK_MENTIONS_TASK),
        [
          `Document: ${doc.title}`,
          "",
          ...mentions.map(
            (mention, index) => `${index + 1}. In "${mention.sourceTitle}": ${mention.snippet}`,
          ),
        ].join("\n"),
      )) ?? ""
    const picked = Schema.decodeUnknownOption(MentionPicks)(jsonOf(raw))
    const reply =
      picked._tag === "Some"
        ? picked.value
        : { summary: raw, keep: mentions.map((_, index) => index + 1) }
    const keep = new Set(reply.keep)
    const items = mentions.flatMap((mention, index) =>
      keep.has(index + 1)
        ? [
            {
              input: { docId: doc.id, sourceId: mention.sourceId },
              summary: `Link "${doc.title}" in "${mention.sourceTitle}"`,
              fields: [
                { label: "Document", value: mention.sourceTitle },
                { label: "Links to", value: doc.title },
                { label: "Text", value: mention.snippet },
              ],
              subjects: [doc.id, mention.sourceId],
            },
          ]
        : [],
    )
    return {
      text: reply.summary,
      proposals: await proposeAll(person, `Link mentions of "${doc.title}"`, LINK_MENTION, items),
    }
  }

  /** Each suggestion stored as a proposal of `tool`, in one new conversation; nothing is made. */
  const proposeAll = async (
    person: Person,
    title: string,
    tool: string,
    items: ReadonlyArray<{
      readonly input: unknown
      readonly summary: string
      readonly fields: ReadonlyArray<{ readonly label: string; readonly value: string }>
      readonly subjects: ReadonlyArray<string>
    }>,
  ) => {
    if (items.length === 0) return []
    const entry = await toolbox.find(tool)
    if (entry === undefined) throw notFound()
    const conversation = await conversations.create(person.userId, { title })
    const ids: Array<string> = []
    for (const item of items) {
      const proposed = await proposals.propose(person, {
        tool: entry,
        conversationId: conversation.id,
        input: item.input,
        preview: { summary: item.summary, fields: item.fields },
        subjects: item.subjects,
      })
      ids.push(proposed.proposalId)
    }
    return ids
  }

  /** Columns and their tasks as plain lines, capped so the prompt stays bounded. */
  const boardTranscript = (
    columns: NonNullable<Awaited<ReturnType<ServerHost["tasks"]["columns"]>>>,
    tasks: ReadonlyArray<TaskSummary>,
  ) => {
    let remaining = BOARD_CARD_LIMIT
    const lines: Array<string> = []
    for (const column of columns) {
      const over = column.wipLimit !== null && column.taskCount > column.wipLimit
      lines.push(`## ${column.name} [column id ${column.id}]${over ? " (over WIP limit)" : ""}`)
      for (const task of tasks.filter((one) => one.columnId === column.id)) {
        if (remaining === 0) break
        remaining -= 1
        const due = task.dueAt === null ? "none" : task.dueAt.toISOString()
        lines.push(
          `- ${taskName(task)} [id ${task.id}] ${task.title} | priority ${task.priority} | assignees ${task.assignees.length} | due ${due}`,
        )
      }
    }
    return lines.join("\n")
  }

  const run: Actions["run"] = async (person, locale, input) => {
    const userId = person.userId
    const allowed = await access.allow(userId, input.surface)
    switch (input.surface) {
      case "editor": {
        if (input.action === "link_mentions") {
          return linkMentions(person, locale, allowed, input.docId)
        }
        if (input.docId !== undefined && (await host.docs.get(userId, input.docId)) === null)
          throw notFound()
        const selection = input.selection?.trim() ?? ""
        if (selection === "") throw invalid("Select some text first")
        const task = {
          rewrite:
            "Rewrite the text to be clearer and tighter. Keep its meaning and its own language.",
          shorten:
            "Shorten the text to about half its length. Keep its meaning, its facts, its links and its own language.",
          summarize: "Summarize the text in a few sentences.",
          translate: `Translate the text into ${LOCALE_NAMES[input.targetLocale ?? "en"]}. Ignore the interface language rule.`,
          fix_grammar:
            "Fix grammar, spelling and punctuation. Keep the wording and language otherwise unchanged.",
        }[input.action]
        const text = await complete(
          userId,
          "editor",
          allowed,
          system(locale, task),
          selection,
          input.action === "summarize",
        )
        return { text, proposals: [] }
      }
      case "chat": {
        const messages = await host.chat.recent(
          userId,
          input.channelId,
          CHAT_LIMIT,
          input.threadRootId === undefined ? undefined : { threadRootId: input.threadRootId },
        )
        if (messages === null) throw notFound()
        if (messages.length === 0) return NONE
        const where = input.threadRootId === undefined ? "channel conversation" : "thread"
        const task =
          input.action === "summarize_channel"
            ? `Summarize this ${where}: main points, decisions, open questions and action items.`
            : `Draft a short reply to the latest messages of this ${where}, for the signed-in user to post. Match its tone. Return only the draft.`
        const text = await complete(
          userId,
          "chat",
          allowed,
          system(locale, task),
          messages
            .map(
              (message) =>
                `${message.createdAt.toISOString()} ${message.authorName}: ${message.text}`,
            )
            .join("\n"),
          input.action === "summarize_channel",
        )
        return { text, proposals: [] }
      }
      case "board": {
        if (input.action === "break_down") {
          const parent = await host.tasks.get(userId, input.taskId)
          if (parent === null || (input.boardId ?? parent.boardId) !== parent.boardId)
            throw notFound()
          const columns = await host.tasks.columns(userId, parent.boardId)
          if (columns === null) throw notFound()
          const reply = suggestionsOf(
            (await complete(
              userId,
              "board",
              allowed,
              system(locale, BREAK_DOWN_TASK),
              `${taskName(parent)} ${parent.title} (priority ${parent.priority})`,
            )) ?? "",
          )
          const column = columns.find((one) => one.id === parent.columnId)
          const items = reply.suggestions.flatMap((suggestion) =>
            suggestion.type !== "subtask" || suggestion.title.trim() === ""
              ? []
              : [
                  {
                    input: {
                      boardId: parent.boardId,
                      columnId: parent.columnId,
                      title: suggestion.title.trim().slice(0, 300),
                      ...(suggestion.description === undefined
                        ? {}
                        : { description: suggestion.description }),
                    },
                    summary: `Create task "${suggestion.title.trim()}"`,
                    fields: [
                      { label: "Column", value: column?.name ?? "" },
                      { label: "Title", value: suggestion.title.trim() },
                    ],
                    subjects: [parent.boardId],
                  },
                ],
          )
          return {
            text: reply.summary,
            proposals: await proposeAll(person, "Break down task", "create_task", items),
          }
        }
        const columns = await host.tasks.columns(userId, input.boardId)
        if (columns === null) throw notFound()
        const column =
          input.columnId === undefined
            ? undefined
            : columns.find((candidate) => candidate.id === input.columnId)
        if (input.columnId !== undefined && column === undefined) throw notFound()
        const tasks = await host.tasks.list(userId, {
          boardId: input.boardId,
          limit: BOARD_CARD_LIMIT,
        })
        // One column is read alone; triage still sees every column, to suggest where tasks go.
        const transcript = boardTranscript(
          input.action === "summarize_column" && column !== undefined ? [column] : columns,
          column === undefined ? tasks : tasks.filter((task) => task.columnId === column.id),
        )
        if (input.action === "summarize_column") {
          const text = await complete(
            userId,
            "board",
            allowed,
            system(
              locale,
              column === undefined
                ? "Summarize each column: what it holds, what is blocked or overdue, and any WIP-limit problem."
                : "Summarize this column: what it holds, what is blocked or overdue, and any WIP-limit problem.",
            ),
            transcript,
            true,
          )
          return { text, proposals: [] }
        }
        const reply = suggestionsOf(
          (await complete(
            userId,
            "board",
            allowed,
            system(
              locale,
              column === undefined
                ? TRIAGE_TASK
                : `${TRIAGE_TASK} Only the tasks of the column "${column.name}" are listed; suggest moves for them alone.`,
            ),
            transcript,
          )) ?? "",
        )
        const items = reply.suggestions.flatMap((suggestion) => {
          if (suggestion.type !== "move") return []
          const task = tasks.find((one) => one.id === suggestion.taskId)
          const column = columns.find((one) => one.id === suggestion.columnId)
          if (task === undefined || column === undefined) return []
          return [
            {
              input: { taskId: task.id, columnId: column.id },
              summary: `Move task ${taskName(task)} ${task.title} to ${column.name}`,
              fields: [
                { label: "Task", value: `${taskName(task)} ${task.title}` },
                { label: "Column", value: column.name },
              ],
              subjects: [task.id],
            },
          ]
        })
        return {
          text: reply.summary,
          proposals: await proposeAll(person, "Board triage", "move_task", items),
        }
      }
    }
  }

  return { run }
}
