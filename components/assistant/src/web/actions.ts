/**
 * What the assistant's one-shot actions do once picked (`contributes.actions`); loaded then.
 *
 * - On text (a selection or the whole text): one call, offered under the text as a preview the
 *   person replaces it with, inserts below, copies, makes again or discards (`TextField.offer`).
 * - A drafted reply goes into the message field; nothing is sent.
 * - Summaries of a channel, a thread or a column, triage, breaking a task down and linking a doc's
 *   mentions answer in the panel, the proposals they made with them.
 * - An event's agenda, meeting preparation and a week's summary are asked in the panel as the
 *   person would ask them ("Prepare me for Hiring sync, today at 3 PM"); the event and the dates
 *   go along as the turn's context, and the assistant reads the calendar through its tools.
 * - Continuing a doc and finding its action items are asked in the panel the same way, the doc
 *   as the context; the assistant proposes the addition or the tasks.
 *
 * Nothing reaches a provider before the person picks an action.
 */
import type { ActionTarget, OpenItem, Period, WebContext } from "@audit/component-sdk/web"
import { type ActionWord, actionWords } from "./action-words.ts"
import { failureOf, refusalOf } from "./api.ts"
import { translator } from "./app.tsx"
import { type ActionAnswer, runAction } from "./store.ts"

/** The text actions, by their id and the server's. */
export type TextAction = "rewrite" | "shorten" | "fix_grammar" | "translate" | "summarize"

const LOCALES = ["en", "es", "pt-BR"] as const

const FAILURES = {
  offline: "failedOffline",
  budget: "failedBudget",
  provider: "failedProvider",
  unavailable: "failedUnavailable",
  unreachable: "failedUnreachable",
  other: "failedOther",
} as const satisfies Readonly<Record<string, ActionWord>>

/** Its words, `{name}` filled from `values`. */
const wordsOf = (context: WebContext) => {
  const pick = context.messages(actionWords)
  return (key: ActionWord, values: Readonly<Record<string, string>> = {}) =>
    pick(key).replaceAll(/\{(\w+)\}/g, (whole, name: string) => values[name] ?? whole)
}

/** One call of `POST /actions`. */
const post = async (
  context: WebContext,
  body: Readonly<Record<string, unknown>>,
  signal?: AbortSignal,
): Promise<ActionAnswer> => {
  const response = await context.api.fetch("/actions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    ...(signal === undefined ? {} : { signal }),
  })
  if (!response.ok) throw await refusalOf(response)
  return (await response.json()) as ActionAnswer
}

/** What went wrong, as what to do about it. */
const failureText = (context: WebContext, error: unknown) =>
  wordsOf(context)(FAILURES[failureOf(error).kind])

/** Offers the result of a text action under the text it was picked on. */
export const offerText = (target: ActionTarget, context: WebContext, action: TextAction) => {
  const say = wordsOf(context)
  const field = target.field
  if (field === null) return
  const text = (field.selection().trim() || field.text().trim()).slice(0, 20000)
  if (text === "") {
    context.toast({ title: say("nothingToRead") })
    return
  }
  const docId = target.item?.kind === "doc" ? target.item.id : undefined
  const own = LOCALES.find((locale) => locale === context.locale) ?? "en"
  field.offer({
    title: say(action),
    replaces: action !== "summarize",
    ...(action === "translate"
      ? {
          choice: {
            label: say("language"),
            value: own,
            options: [
              { value: "en", label: say("english") },
              { value: "es", label: say("spanish") },
              { value: "pt-BR", label: say("portuguese") },
            ],
          },
        }
      : {}),
    result: async (signal, choice) => {
      let answer: ActionAnswer
      try {
        answer = await post(
          context,
          {
            surface: "editor",
            action,
            selection: text,
            ...(docId === undefined ? {} : { docId }),
            ...(action === "translate" ? { targetLocale: choice ?? own } : {}),
          },
          signal,
        )
      } catch (error) {
        throw new Error(failureText(context, error))
      }
      const made = answer.text?.trim() ?? ""
      if (made === "") throw new Error(say("failedOther"))
      return made
    },
  })
}

/** The channel and thread of a message field's or a channel's item. */
const chatOf = (item: OpenItem | null) =>
  item?.kind === "thread" && item.parent?.kind === "channel"
    ? { channelId: item.parent.id, threadRootId: item.id }
    : item?.kind === "channel"
      ? { channelId: item.id }
      : null

/** Drafts a reply into the message field; it is never sent. */
export const draftReply = async (target: ActionTarget, context: WebContext) => {
  const say = wordsOf(context)
  const chat = chatOf(target.item)
  const field = target.field
  if (chat === null || field === null) return
  context.toast({ title: say("drafting") })
  try {
    const answer = await post(context, { surface: "chat", action: "draft_reply", ...chat })
    const draft = answer.text?.trim() ?? ""
    if (draft === "") context.toast({ title: say("draftEmpty") })
    else if (field.text().trim() === "") field.replace(draft)
    else field.insert(` ${draft}`)
  } catch (error) {
    context.toast({ title: failureText(context, error), tone: "error" })
  }
}

/** Runs an action whose answer is read in the panel, as a new conversation's first turn. */
const inPanel = (
  context: WebContext,
  question: string,
  body: Readonly<Record<string, unknown>>,
) => {
  context.panels.open("chat")
  void runAction({
    context,
    question,
    request: (signal) => post(context, body, signal),
    empty: wordsOf(context)("nothingFound"),
    replied: (gist) => {
      const t = translator(context)
      return gist === "" ? t("replied") : t("repliedWith", { answer: gist })
    },
  })
}

export const summarizeChat = (target: ActionTarget, context: WebContext) => {
  const chat = chatOf(target.item)
  if (chat === null || target.item === null) return
  const say = wordsOf(context)
  inPanel(
    context,
    "threadRootId" in chat
      ? say("askThread")
      : say("askChannel", {
          name: target.item.title.startsWith("#") ? target.item.title : `#${target.item.title}`,
        }),
    { surface: "chat", action: "summarize_channel", ...chat },
  )
}

export const columnAction = (
  target: ActionTarget,
  context: WebContext,
  action: "summarize_column" | "triage",
) => {
  const column = target.item
  if (column?.kind !== "column" || column.parent?.kind !== "board") return
  inPanel(
    context,
    wordsOf(context)(action === "triage" ? "askTriage" : "askColumn", { name: column.title }),
    { surface: "board", action, boardId: column.parent.id, columnId: column.id },
  )
}

export const breakDown = (target: ActionTarget, context: WebContext) => {
  const task = target.item
  if (task?.kind !== "task") return
  inPanel(context, wordsOf(context)("askBreakDown", { name: task.title }), {
    surface: "board",
    action: "break_down",
    taskId: task.id,
  })
}

export const linkMentions = (target: ActionTarget, context: WebContext) => {
  const doc = target.item
  if (doc?.kind !== "doc") return
  inPanel(context, wordsOf(context)("askLinks", { name: doc.title }), {
    surface: "editor",
    action: "link_mentions",
    docId: doc.id,
  })
}

const DAY_MS = 86_400_000

/** `instant`'s day where the reader is, as `YYYY-MM-DD`. */
const dayOf = (context: WebContext, instant: Date) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: context.timeZone }).format(instant)

/** A day as a person says it: "today", "tomorrow", else its weekday and date. */
const dayWords = (context: WebContext, instant: Date) => {
  const days = Math.round(
    (Date.parse(dayOf(context, instant)) - Date.parse(dayOf(context, new Date()))) / DAY_MS,
  )
  return Math.abs(days) <= 1
    ? new Intl.RelativeTimeFormat(context.locale, { numeric: "auto" }).format(days, "day")
    : new Intl.DateTimeFormat(context.locale, {
        weekday: "long",
        month: "long",
        day: "numeric",
        timeZone: context.timeZone,
      }).format(instant)
}

/**
 * `period` as a person says it: "today at 3 PM" for a time, its days for whole days (an all-day
 * event, a week shown).
 */
const whenWords = (context: WebContext, period: Period) => {
  const from = new Date(period.from)
  const to = new Date(period.to)
  const clock = new Intl.DateTimeFormat("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone: context.timeZone,
  })
  if (clock.format(from) !== "00:00" || clock.format(to) !== "00:00")
    return wordsOf(context)("dayAt", {
      day: dayWords(context, from),
      time: new Intl.DateTimeFormat(context.locale, {
        timeStyle: "short",
        timeZone: context.timeZone,
      }).format(from),
    })
  // `to` is the midnight after the last day.
  const last = new Date(to.getTime() - 1)
  return dayOf(context, from) === dayOf(context, last)
    ? dayWords(context, from)
    : new Intl.DateTimeFormat(context.locale, {
        month: "short",
        day: "numeric",
        timeZone: context.timeZone,
      }).formatRange(from, last)
}

/** The dates, for the model: its instants as its id, said as `when` to the person. */
const periodItem = (period: Period, when: string): OpenItem => ({
  kind: "period",
  id: `${period.from}/${period.to}`,
  title: when,
})

/**
 * An event's agenda or preparation, asked in the panel as the person would ask it; the event and
 * its dates go along as context, and the assistant reads the event itself.
 */
export const aboutEvent = (
  target: ActionTarget,
  context: WebContext,
  action: "askAgenda" | "askPrep",
) => {
  const event = target.item
  const period = target.period
  if (event === null || period === undefined) return
  const when = whenWords(context, period)
  context.panels.open("chat", {
    ask: wordsOf(context)(action, { name: event.title, when }),
    context: [event, periodItem(period, when)],
  })
}

/**
 * A doc continued, or its action items proposed as tasks, asked in the panel as the person would
 * ask it; the doc goes along as context, and the assistant proposes the edit or the tasks.
 */
export const aboutDoc = (
  target: ActionTarget,
  context: WebContext,
  action: "askContinue" | "askTasks",
) => {
  const doc = target.item
  if (doc?.kind !== "doc") return
  context.panels.open("chat", {
    ask: wordsOf(context)(action, { name: doc.title }),
    context: [doc],
  })
}

/** The days a calendar shows, summarized in the panel; their dates go along as context. */
export const summarizeWeek = (target: ActionTarget, context: WebContext) => {
  const period = target.period
  if (period === undefined) return
  const when = whenWords(context, period)
  context.panels.open("chat", {
    ask: wordsOf(context)("askWeek", { when }),
    context: [periodItem(period, when)],
  })
}
