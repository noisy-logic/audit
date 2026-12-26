import "../../../test/dom.ts"
import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { cleanup, fireEvent, waitFor } from "@testing-library/react"
import { serveApi } from "@audit/web-core/test/api"
import { renderWithProviders } from "../../../test/render.tsx"
// Loaded after dom.ts registers the Lingui macro mock; static imports evaluate too early.
const { ChatNav } = await import("./chat-nav.tsx")

const channel = {
  id: "00000000-0000-4000-8000-0000000000c1",
  kind: "public",
  name: "general",
  topic: "",
  projectId: null,
  people: [],
  archivedAt: null,
  isMember: true,
  notifyLevel: null,
  mutedUntil: null,
  lastReadMessageId: null,
  unread: 0,
  mentions: 0,
  lastMessageAt: null,
  version: 1,
}

beforeEach(() => {
  localStorage.clear()
  serveApi(({ url }) => {
    if (url.pathname === "/api/chat/channels") return Response.json([channel])
    if (url.pathname === "/api/chat/threads") return Response.json([])
    return undefined
  })
})
afterEach(cleanup)

describe("the chat list", () => {
  test("folding a section with focus on one of its rows moves focus to the section's toggle", async () => {
    const view = await renderWithProviders(<ChatNav meId="me" />)
    const row = await view.findByRole("link", { name: /general/ })
    row.focus()
    const toggle = view.getByRole("button", { name: "Channels" })
    // A click that leaves focus where it was, as Safari and touch do.
    fireEvent.click(toggle)
    await waitFor(() => expect(view.queryByRole("link", { name: /general/ })).toBeNull())
    expect(document.activeElement).toBe(toggle)
  })
})
