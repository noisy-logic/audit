import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test"
import { discover } from "../src/accounts/discovery.ts"
import { PDF_BYTES, PNG_BYTES, withParts } from "./support/fixtures.ts"
import { eventually, raw } from "./support/servers.ts"
import { type Harness, startHarness } from "./support/setup.ts"

// Real IMAP server and a database per test.
setDefaultTimeout(30_000)

let harness: Harness | null = null

afterEach(async () => {
  await harness?.close()
  harness = null
})

const day = (n: number) => new Date(Date.UTC(2026, 1, n, 9))

describe("reading", () => {
  test("a message comes with its parts, a sanitised document and counted remote images", async () => {
    harness = await startHarness({ imap: { inbox: [{ raw: withParts() }] } })
    const h = harness
    await h.connectAccount()
    await eventually(
      async () => (await h.host.sql`select 1 from component_mail.attachments`).length === 2,
    )
    const [{ id }] = (await h.host.sql`select id from component_mail.messages`) as [{ id: string }]
    const { message } = await h.json<{
      message: {
        subject: string
        text: string
        document: string
        remoteImages: number
        blockedImages: number
        hasAttachments: boolean
        attachments: Array<{
          id: string
          filename: string
          mimeType: string
          size: number
          inline: boolean
        }>
      }
    }>(h.host.call(h.alice, "GET", `/messages/${id}`))
    expect(message.subject).toBe("Quarterly report")
    expect(message.text).toContain("Pineapple")
    expect(message.hasAttachments).toBe(true)
    expect(
      message.attachments.map(({ filename, mimeType, inline }) => ({ filename, mimeType, inline })),
    ).toEqual([
      { filename: "", mimeType: "image/png", inline: true },
      { filename: "Q1 réport.pdf", mimeType: "application/pdf", inline: false },
    ])
    expect(message.remoteImages).toBe(1)
    expect(message.blockedImages).toBe(1)
    expect(message.document).not.toContain("tracker.example")
    expect(message.document).toContain("<b>Pineapple</b>")

    const page = await h.host.call(h.alice, "GET", `/messages/${id}/document`)
    expect(page.headers.get("content-type")).toBe("text/html; charset=utf-8")
    expect(page.headers.get("content-security-policy")).toEndWith(
      "; sandbox allow-popups allow-popups-to-escape-sandbox",
    )
    expect(page.headers.get("content-security-policy")).toStartWith(
      "default-src 'none'; script-src 'none'; object-src 'none'; img-src https://app.example.test/hooks/mail/ data:",
    )
    // Image links are signed until a second counted from the request, so the two may differ there.
    const unsigned = (document: string) => document.replaceAll(/([?&](?:amp;)?t=)[^"&]+/g, "$1")
    expect(unsigned(await page.text())).toBe(unsigned(message.document))

    const file = message.attachments.find((entry) => !entry.inline)!
    const download = await h.host.call(h.alice, "GET", `/messages/${id}/attachments/${file.id}`)
    expect(download.status).toBe(200)
    expect(download.headers.get("content-disposition")).toBe(
      `attachment; filename="Q1 r_port.pdf"; filename*=UTF-8''${encodeURIComponent("Q1 réport.pdf")}`,
    )
    expect(download.headers.get("x-content-type-options")).toBe("nosniff")
    expect(download.headers.get("content-type")).toBe("application/pdf")
    expect(Buffer.from(await download.arrayBuffer()).equals(PDF_BYTES)).toBe(true)

    const cid = /src="https:\/\/app\.example\.test\/hooks\/mail(\/cid\?t=[^"]+)"/.exec(
      message.document,
    )?.[1]
    expect(cid).toBeDefined()
    const image = await h.host.callHook("GET", cid!)
    expect(image.status).toBe(200)
    expect(image.headers.get("content-type")).toBe("image/png")
    expect(image.headers.get("x-content-type-options")).toBe("nosniff")
    expect(Buffer.from(await image.arrayBuffer()).equals(PNG_BYTES)).toBe(true)

    // The account stays usable after streaming: actions still reach the server.
    await h.json(
      h.host.call(h.alice, "POST", "/messages/actions", {
        body: { messageIds: [id], action: "star" },
      }),
    )
    await eventually(() =>
      (h.imap.server.getMailbox("INBOX").messages[0]?.flags ?? []).includes("\\Flagged"),
    )
  })

  test("large messages fetch their body when opened", async () => {
    harness = await startHarness({
      imap: {
        inbox: [
          {
            raw: raw({
              id: "big@example.org",
              subject: "Big",
              text: `Start ${"x".repeat(5000)} end`,
            }),
          },
        ],
      },
      mail: { limits: { syncBodyBytes: 100 } },
    })
    const h = harness
    await h.connectAccount()
    await eventually(
      async () => (await h.host.sql`select 1 from component_mail.messages`).length === 1,
    )
    const [{ id, body_fetched }] = (await h.host
      .sql`select id, body_fetched from component_mail.messages`) as [
      {
        id: string
        body_fetched: boolean
      },
    ]
    expect(body_fetched).toBe(false)
    const { message } = await h.json<{ message: { text: string; bodyAvailable: boolean } }>(
      h.host.call(h.alice, "GET", `/messages/${id}`),
    )
    expect(message.bodyAvailable).toBe(true)
    expect(message.text.startsWith("Start xxx")).toBe(true)
  })
})

describe("threads", () => {
  test("group by References, In-Reply-To and, for replies without them, the subject", async () => {
    harness = await startHarness({
      imap: {
        inbox: [
          {
            raw: raw({ id: "a1@example.org", subject: "Launch plan", date: day(1) }),
            internaldate: day(1),
          },
          {
            raw: raw({
              id: "a3@example.org",
              subject: "Re: Launch plan",
              references: ["a1@example.org", "a2@example.org"],
              date: day(3),
            }),
            internaldate: day(3),
          },
          {
            raw: raw({ id: "b1@example.org", subject: "Lunch?", date: day(2) }),
            internaldate: day(2),
          },
          {
            raw: raw({ id: "b2@example.org", subject: "RE: AW: lunch?", date: day(4) }),
            internaldate: day(4),
          },
          {
            raw: raw({ id: "c1@example.org", subject: "Lunch?", date: day(5) }),
            internaldate: day(5),
          },
        ],
      },
    })
    const h = harness
    const accountId = await h.connectAccount()
    await eventually(
      async () => (await h.host.sql`select 1 from component_mail.messages`).length === 5,
    )
    // The missing middle message arrives later, in Sent, and joins the same thread.
    h.imap.deliver(
      "Sent",
      raw({
        id: "a2@example.org",
        subject: "Re: Launch plan",
        inReplyTo: "a1@example.org",
        references: ["a1@example.org"],
        date: day(2),
      }),
    )
    await h.json(h.host.call(h.alice, "POST", `/accounts/${accountId}/sync`))
    await eventually(
      async () => (await h.host.sql`select 1 from component_mail.messages`).length === 6,
    )
    const threads = (await h.host
      .sql`select message_id, thread_id from component_mail.messages`) as Array<{
      message_id: string
      thread_id: string
    }>
    const of = (messageId: string) => threads.find((row) => row.message_id === messageId)!.thread_id
    expect(of("a2@example.org")).toBe(of("a1@example.org"))
    expect(of("a3@example.org")).toBe(of("a1@example.org"))
    expect(of("b2@example.org")).toBe(of("b1@example.org"))
    // A new message with the same subject but no reply prefix starts its own thread.
    expect(of("c1@example.org")).not.toBe(of("b1@example.org"))
    expect(of("b1@example.org")).not.toBe(of("a1@example.org"))

    const [{ id: inboxId }] = (await h.host
      .sql`select id from component_mail.folders where path = 'INBOX'`) as [{ id: string }]
    const first = await h.json<{
      threads: Array<{ threadId: string; messageCount: number; subject: string }>
      nextCursor: string
    }>(h.host.call(h.alice, "GET", `/folders/${inboxId}/threads?limit=2`))
    expect(first.threads.map((thread) => [thread.subject, thread.messageCount])).toEqual([
      ["Lunch?", 1],
      ["RE: AW: lunch?", 2],
    ])
    const second = await h.json<{
      threads: Array<{ subject: string; messageCount: number }>
      nextCursor: string | null
    }>(
      h.host.call(h.alice, "GET", `/folders/${inboxId}/threads?limit=2&cursor=${first.nextCursor}`),
    )
    expect(second.threads.map((thread) => [thread.subject, thread.messageCount])).toEqual([
      ["Re: Launch plan", 3],
    ])
    const thread = await h.json<{ messages: Array<{ subject: string }> }>(
      h.host.call(h.alice, "GET", `/threads/${of("a1@example.org")}`),
    )
    expect(thread.messages.map((message) => message.subject)).toEqual([
      "Launch plan",
      "Re: Launch plan",
      "Re: Launch plan",
    ])
  })
})

describe("search", () => {
  test("finds stored mail by words and prefixes, in routes and the app's search", async () => {
    harness = await startHarness({
      imap: {
        inbox: [
          {
            raw: raw({
              id: "s1@example.org",
              subject: "Invoice for March",
              text: "Please pay the amount by Friday.",
            }),
          },
          {
            raw: raw({
              id: "s2@example.org",
              subject: "Holiday photos",
              from: "=?UTF-8?Q?Zo=C3=AB?= <zoe@example.org>",
              text: "Beach and mountains.",
            }),
          },
        ],
      },
    })
    const h = harness
    await h.connectAccount()
    await eventually(
      async () => (await h.host.sql`select 1 from component_mail.messages`).length === 2,
    )
    const search = async (q: string) =>
      (
        await h.json<{ messages: Array<{ subject: string }> }>(
          h.host.call(h.alice, "GET", `/search?q=${encodeURIComponent(q)}`),
        )
      ).messages.map((message) => message.subject)
    expect(await search("invoice")).toEqual(["Invoice for March"])
    expect(await search("moun")).toEqual(["Holiday photos"])
    expect(await search("zoë")).toEqual(["Holiday photos"])
    expect(await search("pay friday")).toEqual(["Invoice for March"])
    expect(await search("'; drop table messages; --")).toEqual([])
    expect(await search("")).toEqual([])
    const hits = await h.host.searchProvider()({ userId: h.alice.id, text: "beach", limit: 5 })
    expect(hits).toEqual([
      expect.objectContaining({
        title: "Holiday photos",
        path: expect.stringMatching(/^\/thread\//),
      }),
    ])
  })
})

describe("discovery", () => {
  test("knows common providers by domain and by MX, and reads SRV records", async () => {
    const none = { mx: async () => [], srv: async () => [] }
    expect(await discover(none, "someone@gmail.com")).toMatchObject({
      source: "preset",
      settings: {
        id: "gmail",
        imap: { host: "imap.gmail.com", port: 993 },
        passwords: "app-password",
      },
    })
    expect(await discover(none, "someone@outlook.com")).toMatchObject({
      settings: { passwords: "oauth-only" },
    })
    expect(
      await discover(
        { mx: async () => ["aspmx.l.google.com."], srv: async () => [] },
        "someone@company.example",
      ),
    ).toMatchObject({ source: "mx", settings: { id: "gmail" } })
    const srv = {
      mx: async () => ["mx.company.example"],
      srv: async (name: string) =>
        name === "_imaps._tcp.company.example"
          ? [{ name: "mail.company.example", port: 993 }]
          : name === "_submission._tcp.company.example"
            ? [{ name: "mail.company.example", port: 587 }]
            : [],
    }
    expect(await discover(srv, "someone@company.example")).toEqual({
      source: "srv",
      settings: {
        id: "custom",
        name: "company.example",
        imap: { host: "mail.company.example", port: 993 },
        smtp: { host: "mail.company.example", port: 587 },
        sentCopy: "append",
        passwords: "password",
      },
    })
    // SRV answers on other ports are ignored, so discovery never suggests a plain port.
    const plain = {
      mx: async () => [],
      srv: async () => [{ name: "mail.company.example", port: 25 }],
    }
    expect(await discover(plain, "someone@company.example")).toBeNull()
  })
})
