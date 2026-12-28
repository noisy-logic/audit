import "../../test/dom.ts"
import { beforeEach, describe, expect, test } from "bun:test"
import type { ChannelId, MessageId } from "@audit/domain/ids"
import { apiRequests, serveApi } from "../../test/api.ts"
import { applyMessageChange } from "./open-windows.ts"
import { channelWindow } from "./window.ts"

// Runs are kept per channel for the page's life: each test reads a channel of its own.
let CHANNEL = "" as ChannelId
let channels = 0
beforeEach(() => {
  channels += 1
  CHANNEL = `0190a3c4-0000-7000-8000-${channels.toString(16).padStart(12, "c")}` as ChannelId
})

const idOf = (n: number) =>
  `0190a3c4-0000-7000-8000-${n.toString(16).padStart(12, "0")}` as MessageId

const message = (n: number, text = `Message ${n}`, version = 1) => ({
  id: idOf(n),
  channelId: CHANNEL,
  threadRootId: null,
  author: { id: "0190a3c4-0000-7000-8000-0000000000aa", name: "Ana" },
  body: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] },
  bodyText: text,
  editedAt: null,
  deletedAt: null,
  replyCount: 0,
  lastReplyAt: null,
  assistedBy: null,
  reactions: [],
  pinned: false,
  saved: false,
  createdAt: new Date(Date.UTC(2026, 0, 1, 0, n)).toISOString(),
  version,
})

type Fixture = ReturnType<typeof message>

/** Answers pages of `all` as the server does: cursors exclusive, oldest first. */
const serve = (all: ReadonlyArray<Fixture>) =>
  serveApi(({ url }) => {
    if (!url.pathname.endsWith(`/api/chat/channels/${CHANNEL}/messages`)) return undefined
    const limit = Number(url.searchParams.get("limit") ?? 50)
    const before = url.searchParams.get("before")
    const after = url.searchParams.get("after")
    if (after !== null) {
      const from = all.filter((entry) => entry.id > after)
      return Response.json({
        messages: from.slice(0, limit),
        hasOlder: true,
        hasNewer: from.length > limit,
        adminRead: false,
      })
    }
    const upTo = before === null ? all : all.filter((entry) => entry.id < before)
    return Response.json({
      messages: upTo.slice(-limit),
      hasOlder: upTo.length > limit,
      hasNewer: before !== null,
      adminRead: false,
    })
  })

const channelOf = (count: number) => Array.from({ length: count }, (_, index) => message(index + 1))

describe("a channel's run of messages", () => {
  test("opens around a linked message of a long channel without loading the rest", async () => {
    serve(channelOf(10_000))
    const window = channelWindow(CHANNEL)
    await window.open(idOf(5_000))
    const state = window.get()
    expect(state.messages.some((entry) => entry.id === idOf(5_000))).toBe(true)
    expect(state.messages.length).toBeLessThanOrEqual(75)
    expect(state.hasOlder && state.hasNewer).toBe(true)
    // A new message far below what is read changes nothing and asks nothing.
    serve(channelOf(10_001))
    await applyMessageChange(CHANNEL, "created", idOf(10_001), null)
    expect(apiRequests).toHaveLength(0)
    expect(window.get().messages).toBe(state.messages)
  })

  test("a live edit asks for that one message, and a new one only for what follows the newest", async () => {
    const all = channelOf(120)
    serve(all)
    const window = channelWindow(CHANNEL)
    await window.open()
    const before = window.get().messages
    expect(before.at(-1)?.id).toBe(idOf(120))

    all[99] = message(100, "Edited", 2)
    serve(all)
    await applyMessageChange(CHANNEL, "edited", idOf(100), null)
    expect(apiRequests.map((request) => request.url.searchParams.get("limit"))).toEqual(["1"])
    expect(window.get().messages.find((entry) => entry.id === idOf(100))?.bodyText).toBe("Edited")
    // Every other message keeps its object: only the edited row draws again.
    expect(window.get().messages[0]).toBe(before[0])

    all.push(message(121))
    serve(all)
    const arrived: Array<string> = []
    const stop = window.onArrive((messages) => arrived.push(...messages.map((entry) => entry.id)))
    await applyMessageChange(CHANNEL, "created", idOf(121), null)
    stop()
    expect(apiRequests.map((request) => request.url.searchParams.get("after"))).toEqual([idOf(120)])
    expect(arrived).toEqual([idOf(121)])
    expect(window.get().messages.at(-1)?.id).toBe(idOf(121))
  })

  test("reading back far drops the newest end, which loads again on the way down", async () => {
    serve(channelOf(2_000))
    const window = channelWindow(CHANNEL)
    await window.open()
    for (let page = 0; page < 14; page++) await window.loadOlder()
    const state = window.get()
    expect(state.messages.length).toBe(600)
    expect(state.hasNewer).toBe(true)
    const held = state.messages.at(-1)?.id ?? ""
    expect(held).not.toBe(idOf(2_000))
    await window.loadNewer()
    expect((window.get().messages.at(-1)?.id ?? "") > held).toBe(true)
  })
})
