import "../../../test/dom.ts"
import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from "bun:test"
import { cleanup } from "@testing-library/react"
import type { ChannelId } from "@audit/domain/ids"
import { serveApi } from "@audit/web-core/test/api"
import { renderWithProviders } from "../../../test/render.tsx"
import { chatKeys } from "@audit/web-core/chat/queries"
import * as formatTime from "@audit/web-core/chat/format-time"
// Loaded after dom.ts registers the Lingui macro mock; static imports evaluate too early.
const { ChannelView } = await import("./channel-view.tsx")

const channelId = "00000000-0000-4000-8000-0000000000c1" as ChannelId
const author = { id: "00000000-0000-4000-8000-0000000000a1", name: "Ana" }

const message = (index: number) => ({
  id: `01900000-0000-7000-8000-${String(index).padStart(12, "0")}`,
  channelId,
  threadRootId: null,
  author,
  body: {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text: `Message ${index}` }] }],
  },
  bodyText: `Message ${index}`,
  editedAt: null,
  deletedAt: null,
  replyCount: 0,
  lastReplyAt: null,
  reactions: [],
  pinned: false,
  saved: false,
  // Ten minutes apart, so each one starts a group of its own.
  createdAt: new Date(Date.UTC(2026, 0, 5, 9, index * 10)).toISOString(),
  version: 1,
})

const header = {
  channel: {
    id: channelId,
    kind: "public",
    name: "general",
    topic: "",
    projectId: null,
    people: [],
    archivedAt: null,
    isMember: false,
    notifyLevel: null,
    mutedUntil: null,
    lastReadMessageId: null,
    unread: 0,
    mentions: 0,
    lastMessageAt: null,
    version: 1,
  },
  members: [],
  myRole: null,
  pinCount: 0,
  adminRead: false,
}

// happy-dom lays nothing out: give the timeline a viewport, or the virtualizer draws no rows.
const ownClientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientHeight")
const clientHeight =
  ownClientHeight ?? Object.getOwnPropertyDescriptor(Element.prototype, "clientHeight")
beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, "clientHeight", {
    configurable: true,
    get(this: HTMLElement) {
      return this.matches("section[tabindex]") ? 600 : (clientHeight?.get?.call(this) ?? 0)
    },
  })
})
afterAll(() => {
  if (ownClientHeight === undefined) {
    Reflect.deleteProperty(HTMLElement.prototype, "clientHeight")
  } else {
    Object.defineProperty(HTMLElement.prototype, "clientHeight", ownClientHeight)
  }
})
afterEach(cleanup)

/** Pages of this many messages, newest first, as the API pages them with its own limit. */
const PAGE = 4

/** The API's message pages over `messages()`: the newest page, or the page before a cursor. */
const serveChannel = (messages: () => ReadonlyArray<{ readonly id: string }>) =>
  serveApi(({ url }) => {
    if (url.pathname === `/api/chat/channels/${channelId}`) return Response.json(header)
    if (url.pathname !== `/api/chat/channels/${channelId}/messages`) return undefined
    const all = messages()
    const before = url.searchParams.get("before")
    const end = before === null ? all.length : all.findIndex((item) => item.id === before)
    const start = Math.max(0, end - PAGE)
    return Response.json({
      messages: all.slice(start, end),
      hasOlder: start > 0,
      hasNewer: end < all.length,
      adminRead: false,
    })
  })

describe("the channel timeline", () => {
  test("a new message keeps every loaded page and renders no message that was already there", async () => {
    let messages = Array.from({ length: 10 }, (_, index) => message(index))
    serveChannel(() => messages)
    const view = await renderWithProviders(<ChannelView channelId={channelId} meId="me" />)
    // The timeline has no height to scroll here, so it loads older pages until the start.
    await view.findByText("Message 0")

    // Every render of a message formats its time; count those for the messages already shown.
    const shown = new Set(messages.map((item) => new Date(item.createdAt).getTime()))
    const format = spyOn(formatTime, "formatMessageTime")
    try {
      messages = [...messages, message(10)]
      // What the realtime event for a new message does: every loaded page is fetched again,
      // each one a message further along.
      await view.queryClient.invalidateQueries({ queryKey: chatKeys.messages(channelId) })
      await view.findByText("Message 10")
      expect(view.getByText("Message 1")).toBeTruthy()
      const again = format.mock.calls.filter(([time]) => shown.has(new Date(time).getTime()))
      expect(again).toEqual([])
    } finally {
      format.mockRestore()
    }
  })
})
