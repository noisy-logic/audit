import { describe, expect, test } from "bun:test"
import { QueryClient } from "@tanstack/query-core"
import { mailActions } from "../../src/web/actions.ts"
import { keys, type ListData, rowOfMessage } from "../../src/web/api.ts"
import type { MailHost, ToastAction } from "../../src/web/host.ts"
import { loadTable, translator } from "../../src/web/i18n.ts"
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

const t = translator(await loadTable("en"), "en")

const source = { kind: "folder", folderId: "inbox", threads: false } as const

/** A host whose actions route answers with `answer`, recording requests and notices. */
const setup = (answer: () => Response) => {
  const posted: Array<unknown> = []
  const notices: Array<{
    readonly tone: string
    readonly text: string
    readonly action?: ToastAction
  }> = []
  const host: MailHost = {
    locale: "en",
    fetch: async (path, init) => {
      if (path === "/messages/actions") posted.push(JSON.parse(String(init?.body)))
      return answer()
    },
    apiUrl: (path) => path,
    toast: {
      success: (text, action) =>
        notices.push({ tone: "success", text, ...(action ? { action } : {}) }),
      error: (text) => notices.push({ tone: "error", text }),
    },
    onRealtime: () => () => undefined,
  }
  const client = new QueryClient()
  const rows = [rowOfMessage(message("m1")), rowOfMessage(message("m2"))]
  client.setQueryData<ListData>(keys.list(source), {
    pages: [{ items: rows, nextCursor: null }],
    pageParams: [null],
  })
  const listed = () =>
    client.getQueryData<ListData>(keys.list(source))?.pages.flatMap((page) => page.items) ?? []
  return { act: mailActions(host, client, t), rows, listed, posted, notices }
}

describe("a message action", () => {
  test("changes the list at once, then tells the server, and offers an undo for a move", async () => {
    const { act, rows, listed, posted, notices } = setup(() => Response.json({ applied: 1 }))
    const done = act({ action: "archive", rows: [rows[0]!] })
    expect(listed().map((row) => row.key)).toEqual(["m2"])
    expect(await done).toBe(true)
    expect(posted).toEqual([{ messageIds: ["m1"], action: "archive" }])
    expect(notices.map((notice) => [notice.tone, notice.action?.label])).toEqual([
      ["success", "Undo"],
    ])
  })

  test("marks read in place", async () => {
    const { act, rows, listed } = setup(() => Response.json({ applied: 1 }))
    await act({ action: "read", rows: [rows[1]!], quiet: true })
    expect(listed().map((row) => row.message.seen)).toEqual([false, true])
  })

  test("puts the list back and says so when the server refuses", async () => {
    const { act, rows, listed, notices } = setup(() =>
      Response.json({ error: { code: "refused", message: "No." } }, { status: 409 }),
    )
    expect(await act({ action: "delete", rows: [rows[0]!] })).toBe(false)
    expect(listed().map((row) => row.key)).toEqual(["m1", "m2"])
    expect(notices.map((notice) => notice.tone)).toEqual(["error"])
  })
})
