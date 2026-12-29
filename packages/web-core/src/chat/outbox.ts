/**
 * Messages written but not yet in the channel: shown at the end of the timeline as sending, queued
 * while offline, or failed with Send again. The composer empties as soon as a message is handed
 * here, so writing the next one never waits for the network. Leaving the page while any are
 * waiting asks first (`watchUnsentWrites`).
 */
import type { Message } from "@audit/domain/chat/schema"
import type { ChannelId } from "@audit/domain/ids"
import type { RichDoc } from "@audit/domain/tasks/schema"
import { callApi } from "../api.ts"
import { isOnline, subscribeOnline } from "../connection.ts"
import { createStore, type Readable } from "../store.ts"
import { watchUnsentWrites } from "../writes.ts"
import { putMessage } from "./window.ts"

export type OutgoingState = "sending" | "queued" | "failed"

export interface Outgoing {
  readonly key: string
  readonly channelId: ChannelId
  readonly body: RichDoc
  readonly state: OutgoingState
  readonly at: Date
}

const store = createStore<ReadonlyArray<Outgoing>>([])

/** Every message not yet in its channel, oldest first. */
export const outbox: Readable<ReadonlyArray<Outgoing>> = store

let counter = 0
let watching = false

const setState = (key: string, state: OutgoingState) =>
  store.set(store.get().map((item) => (item.key === key ? { ...item, state } : item)))

const drop = (key: string) => store.set(store.get().filter((item) => item.key !== key))

const deliver = async (key: string) => {
  const item = store.get().find((entry) => entry.key === key)
  if (item === undefined) return
  if (!isOnline()) {
    setState(key, "queued")
    return
  }
  setState(key, "sending")
  try {
    const sent: Message = await callApi((api) =>
      api.chat.postMessage({ params: { channelId: item.channelId }, payload: { body: item.body } }),
    )
    // In the timeline first, then out of here: the message never blinks out between the two.
    putMessage(sent)
    drop(key)
  } catch {
    setState(key, isOnline() ? "failed" : "queued")
  }
}

const start = () => {
  if (watching) return
  watching = true
  watchUnsentWrites(() => store.get().length > 0)
  // Back online: what waited goes in the order it was written.
  subscribeOnline(() => {
    if (!isOnline()) return
    void (async () => {
      for (const item of store.get()) if (item.state === "queued") await deliver(item.key)
    })()
  })
}

/** Hands a message to the outbox; it goes now, or when the connection is back. */
export const sendMessage = (channelId: ChannelId, body: RichDoc): void => {
  start()
  counter += 1
  const key = `outgoing:${Date.now()}:${counter}`
  store.set([...store.get(), { key, channelId, body, state: "sending", at: new Date() }])
  void deliver(key)
}

/** Tries a failed message again. */
export const retryMessage = (key: string): void => void deliver(key)

/** Gives up on a failed or queued message. */
export const discardMessage = (key: string): void => drop(key)
