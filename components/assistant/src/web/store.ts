/**
 * The open conversation, kept for the whole visit: the panel may close, move beside the page or
 * over it, and the answer that streams goes on. A turn is the person's question and the answer
 * after it: its text as it streams, the tools it used, the proposals it made, and how it ended.
 * Nothing is sent to a provider but what the person sends (`send`, `retry`).
 */
import type { OpenItem, WebContext } from "@audit/component-sdk/web"
import { announce } from "@audit/web-core/announce"
import { createSignal } from "solid-js"
import { createStore, produce } from "solid-js/store"
import { type Conversation, type Failure, failureOf, keys, type Message, refusalOf } from "./api.ts"

export interface Answer {
  /** The answer's Markdown, with its generated blocks, as it has arrived. */
  readonly text: string
  /** Names of the tools it read with, in order; a proposal is not a read, and shows on its own. */
  readonly tools: ReadonlyArray<string>
  readonly proposals: ReadonlyArray<string>
  readonly status: "streaming" | "done" | "stopped" | "failed"
  readonly failure: Failure | null
}

export interface Turn {
  /** The question's id once stored; a local one before. */
  readonly id: string
  readonly question: string
  readonly answer: Answer | null
}

interface State {
  conversationId: string | null
  turns: Array<Turn>
  loading: boolean
  /** The conversation could not be read. */
  failed: boolean
}

const [state, setState] = createStore<State>({
  conversationId: null,
  turns: [],
  loading: false,
  failed: false,
})
const [draft, setDraft] = createSignal("")

export { draft, setDraft, state }

let controller: AbortController | null = null
let local = 0

const textOf = (message: Message) =>
  message.parts.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("")

/**
 * The start of an answer as a screen reader hears it once the answer is complete: its first
 * sentence of text, at most 150 characters, without Markdown or generated blocks; "" if it has none.
 */
export const gistOf = (markdown: string): string => {
  const text = markdown
    .replaceAll(/```[\s\S]*?(```|$)/g, " ")
    .replaceAll(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replaceAll(/^\s{0,3}(#{1,6}|[-*+>]|\d+[.)])\s+/gm, "")
    .replaceAll(/[*_`~|]/g, "")
    .replaceAll(/\s+/g, " ")
    .trim()
  const sentence = /^.+?[.!?](?=\s|$)/.exec(text)?.[0] ?? text
  return sentence.length > 150 ? `${sentence.slice(0, 149).trimEnd()}…` : sentence
}

/** A tool's result that is no proposal: the answer read something. */
const isRead = (output: unknown) =>
  !(typeof output === "object" && output !== null && "proposalId" in output)

/** Stored messages as turns: each question, then everything the assistant did until the next. */
export const turnsOf = (messages: ReadonlyArray<Message>): Array<Turn> => {
  const turns: Array<Turn> = []
  for (const message of messages) {
    if (message.role === "user") {
      turns.push({ id: message.id, question: textOf(message), answer: null })
      continue
    }
    const last = turns.at(-1)
    if (last === undefined) continue
    const answer: Answer = last.answer ?? {
      text: "",
      tools: [],
      proposals: [],
      status: "done",
      failure: null,
    }
    const tools = message.parts.flatMap((part) =>
      part.type === "tool-result" && isRead(part.output) ? [part.name] : [],
    )
    const proposals = message.parts.flatMap((part) =>
      part.type === "proposal" ? [part.proposalId] : [],
    )
    turns[turns.length - 1] = {
      ...last,
      answer: {
        ...answer,
        text: answer.text + textOf(message),
        tools: [...answer.tools, ...tools],
        proposals: [...answer.proposals, ...proposals],
      },
    }
  }
  return turns
}

const setAnswer = (index: number, change: (answer: Answer) => Answer) =>
  setState(
    produce((draft) => {
      const turn = draft.turns[index]
      if (turn?.answer !== null && turn?.answer !== undefined)
        draft.turns[index] = { ...turn, answer: change(turn.answer) }
    }),
  )

// The open conversation outlives a page load in this tab, as the open panel does.
const OPEN_KEY = "assistant:conversation"
const remember = (id: string | null) => {
  if (id === null) sessionStorage.removeItem(OPEN_KEY)
  else sessionStorage.setItem(OPEN_KEY, id)
}

/** Opens a stored conversation, or a new one with `null`. */
export const openConversation = async (context: WebContext, id: string | null) => {
  controller?.abort()
  remember(id)
  setState({ conversationId: id, turns: [], failed: false, loading: id !== null })
  if (id === null) return
  try {
    const read = await context.api.json<{ messages: ReadonlyArray<Message> }>(
      "GET",
      `/conversations/${id}`,
    )
    if (state.conversationId !== id) return
    setState({ turns: turnsOf(read.messages), loading: false })
  } catch {
    if (state.conversationId === id) setState({ loading: false, failed: true })
  }
}

/** Opens the conversation this tab had open before the page loaded, unless it is gone. */
export const restoreConversation = async (context: WebContext) => {
  const id = sessionStorage.getItem(OPEN_KEY)
  if (id === null || state.conversationId !== null) return
  await openConversation(context, id)
  if (state.conversationId === id && state.failed) await openConversation(context, null)
}

/**
 * Another window of the person changed conversation `id`: the list is asked again, and the open
 * one takes the turns it gained, or closes once deleted. A turn streaming here is left alone.
 */
export const followConversation = async (
  context: WebContext,
  change: { readonly conversationId?: unknown; readonly deleted?: unknown },
) => {
  void context.queryClient.invalidateQueries({ queryKey: keys.conversations })
  void context.queryClient.invalidateQueries({ queryKey: keys.proposals })
  const id = change.conversationId
  const busy = () => state.turns.some((turn) => turn.answer?.status === "streaming")
  if (typeof id !== "string" || id !== state.conversationId || busy()) return
  if (change.deleted === true) return openConversation(context, null)
  try {
    const read = await context.api.json<{ messages: ReadonlyArray<Message> }>(
      "GET",
      `/conversations/${id}`,
    )
    const turns = turnsOf(read.messages)
    // Its own turn, already shown, is not drawn again.
    if (state.conversationId === id && !busy() && turns.length !== state.turns.length)
      setState({ turns })
  } catch {
    // The next change asks again.
  }
}

/** Reads one streamed turn's events into the answer of turn `index`. */
const follow = async (
  response: Response,
  index: number,
  context: WebContext,
  replied: (gist: string) => string,
): Promise<void> => {
  const reader = response.body?.getReader()
  if (reader === undefined) return
  const decoder = new TextDecoder()
  let buffer = ""
  let ended = false
  const handle = (event: { readonly type: string } & Readonly<Record<string, unknown>>) => {
    switch (event.type) {
      case "question":
        return setState(
          produce((draft) => {
            const turn = draft.turns[index]
            if (turn !== undefined) draft.turns[index] = { ...turn, id: String(event.id) }
          }),
        )
      case "delta":
        return setAnswer(index, (answer) => ({ ...answer, text: answer.text + String(event.text) }))
      case "tool_result":
        if (!isRead(event.output)) return
        return setAnswer(index, (answer) => ({
          ...answer,
          tools: [...answer.tools, String(event.name)],
        }))
      case "proposal":
        void context.queryClient.invalidateQueries({ queryKey: keys.proposals })
        return setAnswer(index, (answer) => ({
          ...answer,
          proposals: [...answer.proposals, String(event.proposalId)],
        }))
      case "done":
        ended = true
        announce(replied(gistOf(state.turns[index]?.answer?.text ?? "")))
        return setAnswer(index, (answer) => ({ ...answer, status: "done" }))
      case "error":
        ended = true
        return setAnswer(index, (answer) => ({
          ...answer,
          status: "failed",
          failure: failureOf(new Error(String(event.message))),
        }))
    }
  }
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    let end = buffer.indexOf("\n\n")
    while (end !== -1) {
      const block = buffer.slice(0, end)
      buffer = buffer.slice(end + 2)
      end = buffer.indexOf("\n\n")
      const data = block
        .split("\n")
        .flatMap((line) => (line.startsWith("data: ") ? [line.slice(6)] : []))
        .join("\n")
      if (data === "") continue
      try {
        handle(JSON.parse(data))
      } catch {
        // A broken event is skipped; the stream goes on.
      }
    }
  }
  if (!ended) setAnswer(index, (answer) => ({ ...answer, status: "done" }))
}

export interface SendOptions {
  readonly context: WebContext
  readonly text: string
  /** What the person has open and kept in the context. */
  readonly open: ReadonlyArray<OpenItem>
  /** Said to screen readers once the answer is complete, from the start of its text. */
  readonly replied: (gist: string) => string
}

const streaming = () => state.turns.some((turn) => turn.answer?.status === "streaming")
const OFFLINE = Symbol("offline")
const LOCAL = "local-"
const freshAnswer = (): Answer => ({
  text: "",
  tools: [],
  proposals: [],
  status: "streaming",
  failure: null,
})

/**
 * Follows the answer to turn `index` that `request` starts; Stop aborts it, and a failure stays
 * on the turn with its reason.
 */
const answer = async (
  options: Omit<SendOptions, "text">,
  index: number,
  request: (signal: AbortSignal) => Promise<Response>,
) => {
  const { context } = options
  const own = new AbortController()
  controller = own
  const signal = own.signal
  // A stream that loses the network stalls instead of failing: going offline ends it at once.
  const offline = () => own.abort(OFFLINE)
  window.addEventListener("offline", offline)
  try {
    const response = await request(signal)
    if (!response.ok) throw await refusalOf(response)
    await follow(response, index, context, options.replied)
    void context.queryClient.invalidateQueries({ queryKey: keys.conversations })
  } catch (error) {
    if (signal.aborted && signal.reason !== OFFLINE) {
      setAnswer(index, (answer) => ({ ...answer, status: "stopped" }))
      return
    }
    const failure: Failure =
      signal.reason === OFFLINE ? { kind: "offline", detail: "" } : failureOf(error)
    setAnswer(index, (answer) => ({ ...answer, status: "failed", failure }))
  } finally {
    window.removeEventListener("offline", offline)
    if (controller === own) controller = null
  }
}

const turnBody = (open: ReadonlyArray<OpenItem>, extra?: { readonly text: string }) => ({
  method: "POST",
  headers: { "content-type": "application/json", accept: "text/event-stream" },
  body: JSON.stringify({ ...extra, context: open.slice(0, 10) }),
})

/** Sends `text` as the person's next message and follows the answer. */
export const send = async (options: SendOptions): Promise<void> => {
  const { context, text, open } = options
  if (streaming()) return
  local += 1
  const index = state.turns.length
  setState(
    produce((draft) => {
      draft.turns.push({ id: `${LOCAL}${local}`, question: text, answer: freshAnswer() })
    }),
  )
  await answer(options, index, async (signal) => {
    let id = state.conversationId
    if (id === null) {
      // The item the person has open names the conversation's context: it ends when they lose it.
      const subject = open.find((item) => item.kind === "task" || item.kind === "doc")
      const created = await context.api.json<Conversation>("POST", "/conversations", {
        title: text.slice(0, 200),
        ...(subject === undefined ? {} : { contextEntityId: subject.id }),
      })
      id = created.id
      remember(id)
      setState({ conversationId: id })
      void context.queryClient.invalidateQueries({ queryKey: keys.conversations })
    }
    return context.api.fetch(`/conversations/${id}/messages`, {
      ...turnBody(open, { text }),
      signal,
    })
  })
}

/** Stops the answer that streams; what arrived stays. */
export const stop = () => controller?.abort()

/** Whether turn `index` may be asked again: the last one, once its answer stopped or failed. */
export const canRetry = (index: number): boolean => {
  const status = state.turns[index]?.answer?.status
  return index === state.turns.length - 1 && (status === "stopped" || status === "failed")
}

/** What a one-shot action answered: its text and the proposals it stored. */
export interface ActionAnswer {
  readonly text: string | null
  readonly proposals: ReadonlyArray<string>
}

export interface ActionRun {
  readonly context: WebContext
  /** What was asked, shown as the person's question. */
  readonly question: string
  readonly request: (signal: AbortSignal) => Promise<ActionAnswer>
  /** The answer when the action had nothing to say. */
  readonly empty: string
  /** Said to screen readers once the answer is there, from the start of its text. */
  readonly replied: (gist: string) => string
}

/** One-shot actions shown as turns, by turn id: Retry runs the action again. */
const actionRuns = new Map<string, ActionRun>()

const answerAction = async (run: ActionRun, index: number) => {
  controller?.abort()
  controller = new AbortController()
  const signal = controller.signal
  try {
    const answer = await run.request(signal)
    if (answer.proposals.length > 0)
      void run.context.queryClient.invalidateQueries({ queryKey: keys.proposals })
    const text = answer.text?.trim() || (answer.proposals.length > 0 ? "" : run.empty)
    announce(run.replied(gistOf(text)))
    setAnswer(index, (previous) => ({
      ...previous,
      text,
      proposals: answer.proposals,
      status: "done",
    }))
  } catch (error) {
    setAnswer(index, (previous) =>
      signal.aborted
        ? { ...previous, status: "stopped" }
        : { ...previous, status: "failed", failure: failureOf(error) },
    )
  } finally {
    if (controller?.signal === signal) controller = null
  }
}

/**
 * Shows a one-shot action as the first turn of a new conversation: what was asked, then its
 * answer and the proposals it stored once it comes. Nothing is asked of a provider but `request`.
 */
export const runAction = async (run: ActionRun): Promise<void> => {
  local += 1
  const id = `action-${local}`
  actionRuns.set(id, run)
  controller?.abort()
  remember(null)
  setState({
    conversationId: null,
    turns: [{ id, question: run.question, answer: freshAnswer() }],
    loading: false,
    failed: false,
  })
  await answerAction(run, 0)
}

/**
 * Asks the question of the last turn again, in place of its stopped or failed answer: a one-shot
 * action runs again, a question the server never stored is simply sent again.
 */
export const retry = async (options: Omit<SendOptions, "text">) => {
  const index = state.turns.length - 1
  const turn = state.turns[index]
  if (turn === undefined || !canRetry(index) || streaming()) return
  const action = actionRuns.get(turn.id)
  if (action !== undefined) {
    setAnswer(index, freshAnswer)
    return answerAction(action, index)
  }
  const conversationId = state.conversationId
  if (conversationId === null || turn.id.startsWith(LOCAL)) {
    setState(produce((draft) => void draft.turns.splice(index, 1)))
    return send({ ...options, text: turn.question })
  }
  setAnswer(index, freshAnswer)
  await answer(options, index, (signal) =>
    options.context.api.fetch(`/conversations/${conversationId}/messages/${turn.id}/retry`, {
      ...turnBody(options.open),
      signal,
    }),
  )
}

/** Deletes conversation `id`; an open one leaves the panel empty. */
export const removeConversation = async (context: WebContext, id: string) => {
  await context.api.json("DELETE", `/conversations/${id}`)
  if (state.conversationId === id) await openConversation(context, null)
  await context.queryClient.invalidateQueries({ queryKey: keys.conversations })
}

/** Forgets everything (the person signed out, or AI went away). */
export const resetConversation = () => {
  controller?.abort()
  remember(null)
  setState({ conversationId: null, turns: [], loading: false, failed: false })
  setDraft("")
}
