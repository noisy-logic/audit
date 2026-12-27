import { expect, test } from "bun:test"
import { QueryClient } from "@tanstack/query-core"
import { keys, type ListData, rowOfMessage } from "../../src/web/api.ts"
import type { MailHost } from "../../src/web/host.ts"
import { refreshLists } from "../../src/web/live.ts"
import type { MessageSummary } from "../../src/web/types.ts"

const message = (id: string): MessageSummary => ({
  id,
  accountId: "a1",
  folderId: "inbox",
  threadId: id,
  subject: `Subject ${id}`,
  from: { address: "ana@example.org" },
  to: [],
  cc: [],
  date: "2026-01-01T00:00:00Z",
  receivedAt: "2026-01-01T00:00:00Z",
  seen: false,
  flagged: false,
  answered: false,
  hasAttachments: false,
  snippet: "",
  size: 1,
})

const source = { kind: "folder", folderId: "inbox", threads: false } as const

test("a new message patches a long list from its first page, without fetching the others", async () => {
  const asked: Array<string> = []
  const host: MailHost = {
    locale: "en",
    // The server now has `new` on top, `m2` gone (deleted elsewhere) and `m5` moved up.
    fetch: async (path) => {
      asked.push(path)
      return Response.json({
        messages: [message("new"), message("m1"), message("m5")],
        nextCursor: "c-new",
      })
    },
    apiUrl: (path) => path,
    toast: { success: () => {}, error: () => {} },
    onRealtime: () => () => {},
  }
  const client = new QueryClient()
  const page = (ids: ReadonlyArray<string>, nextCursor: string | null) => ({
    items: ids.map((id) => rowOfMessage(message(id))),
    nextCursor,
  })
  client.setQueryData<ListData>(keys.list(source), {
    pages: [page(["m1", "m2", "m3"], "c1"), page(["m4", "m5", "m6"], "c2"), page(["m7"], null)],
    pageParams: [null, "c1", "c2"],
  })

  await refreshLists(host, client)

  expect(asked).toEqual(["/folders/inbox/messages?"])
  const data = client.getQueryData<ListData>(keys.list(source))!
  expect(data.pages.map((each) => each.items.map((row) => row.key))).toEqual([
    ["new", "m1", "m5"],
    ["m4", "m6"],
    ["m7"],
  ])
  // Scrolling on continues where the loaded pages end.
  expect(data.pages.map((each) => each.nextCursor)).toEqual(["c1", "c2", null])
})
