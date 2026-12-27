/**
 * The part of a channel's history the screen holds: a run of messages, oldest first, that grows
 * a page at a time at either end and is patched message by message. A long channel is never
 * loaded whole: a permalink opens the run around its message, and the run drops pages at the far
 * end once it holds more than `MAX_HELD`. Realtime changes patch it (`applyMessageChange`); none
 * of them loads the channel again.
 */
import type { Message, MessagePage, MessagePageQuery } from "@audit/domain/chat/schema"
import type { ChannelId, MessageId } from "@audit/domain/ids"
import { callApi } from "../api.ts"
import { createStore, type Readable } from "../store.ts"

export const WINDOW_PAGE = 50
/** Around a permalink: this many before it, the rest from it on. */
const AROUND = 25
/** Messages held at most; loading past it drops the far end, which loads again when reached. */
const MAX_HELD = 600
/** Channels whose runs are kept for going back to them. */
const KEPT_WINDOWS = 8
/** The lowest message id: `after` it is the channel's first page. */
const BEFORE_ALL = "00000000-0000-0000-0000-000000000000" as MessageId

export interface WindowState {
  readonly status: "loading" | "ready" | "error"
  readonly error: unknown
  /** Oldest first. */
  readonly messages: ReadonlyArray<Message>
  readonly hasOlder: boolean
  readonly hasNewer: boolean
  readonly loadingOlder: boolean
  readonly loadingNewer: boolean
  /** Changes when the run is replaced (opened around a message, back to the newest). */
  readonly epoch: number
}

export interface ChannelWindow extends Readable<WindowState> {
  readonly channelId: ChannelId
  /** Opens the newest page, or the run around `messageId`; kept as is when it already holds it. */
  readonly open: (messageId?: MessageId) => Promise<void>
  readonly loadOlder: () => Promise<void>
  readonly loadNewer: () => Promise<void>
  /** Puts a message the server returned in place (or at the end when it is new and newest). */
  readonly put: (message: Message) => void
  /** Messages that arrived live, in order; for the announcement of others' messages. */
  readonly onArrive: (listener: (messages: ReadonlyArray<Message>) => void) => () => void
}

type Fetch = (query: MessagePageQuery) => Promise<MessagePage>

const INITIAL: WindowState = {
  status: "loading",
  error: null,
  messages: [],
  hasOlder: false,
  hasNewer: false,
  loadingOlder: false,
  loadingNewer: false,
  epoch: 0,
}

const merge = (
  held: ReadonlyArray<Message>,
  incoming: ReadonlyArray<Message>,
): ReadonlyArray<Message> => {
  if (incoming.length === 0) return held
  const byId = new Map(held.map((message) => [message.id, message]))
  for (const message of incoming) byId.set(message.id, message)
  // UUIDv7 ids sort as the messages were written.
  return [...byId.values()].toSorted((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
}

const createWindow = (channelId: ChannelId, fetch: Fetch): ChannelWindow & LiveHooks => {
  const store = createStore<WindowState>(INITIAL)
  const arrive = new Set<(messages: ReadonlyArray<Message>) => void>()
  const update = (patch: Partial<WindowState>) => store.set({ ...store.get(), ...patch })
  // One request at a time: a live change never races a page load over the same run.
  let queue: Promise<unknown> = Promise.resolve()
  const serial = <T>(work: () => Promise<T>): Promise<T> => {
    const next = queue.then(work, work)
    queue = next.catch(() => undefined)
    return next
  }
  let opened = false

  const replace = (messages: ReadonlyArray<Message>, hasOlder: boolean, hasNewer: boolean) =>
    update({
      status: "ready",
      error: null,
      messages,
      hasOlder,
      hasNewer,
      loadingOlder: false,
      loadingNewer: false,
      epoch: store.get().epoch + 1,
    })

  const openNewest = async () => {
    const page = await fetch({ limit: WINDOW_PAGE })
    replace(page.messages, page.hasOlder, false)
  }

  const openAround = async (messageId: MessageId) => {
    const older = await fetch({ before: messageId, limit: AROUND })
    const from = older.messages.at(-1)?.id ?? BEFORE_ALL
    const newer = await fetch({ after: from, limit: WINDOW_PAGE })
    replace(merge(older.messages, newer.messages), older.hasOlder, newer.hasNewer)
  }

  const open = (messageId?: MessageId) =>
    serial(async () => {
      const state = store.get()
      const holds = messageId === undefined || state.messages.some((m) => m.id === messageId)
      if (
        opened &&
        state.status === "ready" &&
        holds &&
        (messageId !== undefined || !state.hasNewer)
      ) {
        return
      }
      opened = true
      if (state.status !== "ready") update({ status: "loading" })
      try {
        await (messageId === undefined ? openNewest() : openAround(messageId))
      } catch (error) {
        opened = false
        update({ status: "error", error })
      }
    })

  const loadOlder = () => {
    const state = store.get()
    const oldest = state.messages[0]
    if (!state.hasOlder || state.loadingOlder || oldest === undefined) return Promise.resolve()
    update({ loadingOlder: true })
    return serial(async () => {
      try {
        const page = await fetch({ before: oldest.id, limit: WINDOW_PAGE })
        const now = store.get()
        let messages = merge(now.messages, page.messages)
        let hasNewer = now.hasNewer
        // Too many held: the newest end goes, below what is read.
        if (messages.length > MAX_HELD) {
          messages = messages.slice(0, MAX_HELD)
          hasNewer = true
        }
        update({ messages, hasOlder: page.hasOlder, hasNewer, loadingOlder: false })
      } catch {
        update({ loadingOlder: false })
      }
    })
  }

  const loadNewer = () => {
    const state = store.get()
    const newest = state.messages.at(-1)
    if (!state.hasNewer || state.loadingNewer || newest === undefined) return Promise.resolve()
    update({ loadingNewer: true })
    return serial(async () => {
      try {
        const page = await fetch({ after: newest.id, limit: WINDOW_PAGE })
        const now = store.get()
        let messages = merge(now.messages, page.messages)
        let hasOlder = now.hasOlder
        if (messages.length > MAX_HELD) {
          messages = messages.slice(messages.length - MAX_HELD)
          hasOlder = true
        }
        update({ messages, hasOlder, hasNewer: page.hasNewer, loadingNewer: false })
      } catch {
        update({ loadingNewer: false })
      }
    })
  }

  const put = (message: Message) => {
    const state = store.get()
    if (message.threadRootId !== null) return
    const index = state.messages.findIndex((held) => held.id === message.id)
    if (index >= 0) {
      const held = state.messages[index]
      // An older copy (a late answer) never overwrites a newer one.
      if (held !== undefined && held.version > message.version) return
      const messages = state.messages.slice()
      messages[index] = message
      update({ messages })
      return
    }
    const newest = state.messages.at(-1)
    if (state.hasNewer || (newest !== undefined && message.id < newest.id)) return
    update({ messages: [...state.messages, message] })
  }

  return {
    channelId,
    get: store.get,
    subscribe: store.subscribe,
    open,
    loadOlder,
    loadNewer,
    put,
    onArrive: (listener) => {
      arrive.add(listener)
      return () => arrive.delete(listener)
    },
    // Live changes, used by `applyMessageChange` below.
    created: () =>
      serial(async () => {
        const state = store.get()
        if (state.status !== "ready" || state.hasNewer) return
        const newest = state.messages.at(-1)
        const page = await fetch(
          newest === undefined ? { limit: WINDOW_PAGE } : { after: newest.id, limit: WINDOW_PAGE },
        )
        const held = new Set(store.get().messages.map((message) => message.id))
        const fresh = page.messages.filter((message) => !held.has(message.id))
        update({ messages: merge(store.get().messages, page.messages), hasNewer: page.hasNewer })
        if (fresh.length > 0) for (const listener of arrive) listener(fresh)
      }),
    changed: (messageId: MessageId) =>
      serial(async () => {
        const state = store.get()
        const index = state.messages.findIndex((message) => message.id === messageId)
        if (index < 0) return
        const previous = state.messages[index - 1]
        const next = state.messages[index + 1]
        // The one message, asked by its neighbours: the API reads pages, not single messages.
        const page = await fetch(
          previous !== undefined
            ? { after: previous.id, limit: 1 }
            : next !== undefined
              ? { before: next.id, limit: 1 }
              : { after: BEFORE_ALL, limit: 1 },
        )
        const found = page.messages.find((message) => message.id === messageId)
        if (found !== undefined) put(found)
        else update({ messages: store.get().messages.filter((m) => m.id !== messageId) })
      }),
    reload: () => serial(openNewest),
  }
}

interface LiveHooks {
  readonly created: () => Promise<void>
  readonly changed: (messageId: MessageId) => Promise<void>
  readonly reload: () => Promise<void>
}

const windows = new Map<string, ChannelWindow & LiveHooks>()

const keep = (key: string, made: () => ChannelWindow & LiveHooks) => {
  const found = windows.get(key)
  if (found !== undefined) {
    // Most recently used last, so the oldest goes first.
    windows.delete(key)
    windows.set(key, found)
    return found
  }
  const created = made()
  windows.set(key, created)
  for (const old of windows.keys()) {
    if (windows.size <= KEPT_WINDOWS) break
    windows.delete(old)
  }
  return created
}

/** The run of a channel the person reads as a member. */
export const channelWindow = (channelId: ChannelId): ChannelWindow =>
  keep(`member:${channelId}`, () =>
    createWindow(channelId, (query) =>
      callApi((api) => api.chat.messages({ params: { channelId }, query })),
    ),
  )

/** A private channel as an administrator reads it (logged by the server). */
export const adminChannelWindow = (channelId: ChannelId): ChannelWindow =>
  keep(`admin:${channelId}`, () =>
    createWindow(channelId, (query) =>
      callApi((api) => api.chat.adminMessages({ params: { channelId }, query })),
    ),
  )

/** Puts a message an action got back into every run holding its channel. */
export const putMessage = (message: Message): void => {
  for (const window of windows.values()) {
    if (window.channelId === message.channelId) window.put(message)
  }
}

export type MessageChangeKind =
  | "created"
  | "edited"
  | "deleted"
  | "pinned"
  | "unpinned"
  | "reaction_changed"
  | "thread_reply"
  | "purged"

/**
 * Patches the runs of `channelId` after a live change: one page of new messages, or one message.
 * Settles once every run is patched.
 */
export const applyMessageChange = (
  channelId: ChannelId,
  kind: MessageChangeKind,
  messageId: MessageId,
  threadRootId: MessageId | null,
): Promise<unknown> => {
  const patches: Array<Promise<unknown>> = []
  for (const window of windows.values()) {
    if (window.channelId !== channelId || window.get().status !== "ready") continue
    if (kind === "created") patches.push(window.created())
    else if (kind === "purged") patches.push(window.reload())
    // A reply changes its root's count and last reply; an edit or a reaction in a thread does not.
    else if (kind === "thread_reply") {
      if (threadRootId !== null) patches.push(window.changed(threadRootId))
    } else if (threadRootId === null) patches.push(window.changed(messageId))
  }
  return Promise.all(patches)
}

/** Forgets every run: the person signed out, or the connection could not resume. */
export const reloadWindows = (): void => {
  for (const window of windows.values()) if (window.get().status === "ready") void window.reload()
}
