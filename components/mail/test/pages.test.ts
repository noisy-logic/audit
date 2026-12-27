/**
 * Routes the Mail pages need: the unread badge, refused actions, message paths, the unified
 * inbox, contacts, search operators and images per sender.
 */
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test"
import { withParts } from "./support/fixtures.ts"
import { member } from "./support/host.ts"
import { eventually, raw, USER } from "./support/servers.ts"
import { type Harness, startHarness } from "./support/setup.ts"

setDefaultTimeout(30_000)

let harness: Harness | null = null

afterEach(async () => {
  await harness?.close()
  harness = null
})

const inbox = (count: number, seen = false) =>
  Array.from({ length: count }, (_, index) => ({
    raw: raw({
      id: `m${index + 1}@example.org`,
      subject: `Message ${index + 1}`,
      date: new Date(Date.UTC(2024, 0, 1 + index)),
    }),
    flags: seen ? ["\\Seen"] : [],
  }))

const messageCount = async (h: Harness) =>
  (
    (await h.host.sql`select count(*)::int as count from component_mail.messages`) as Array<{
      count: number
    }>
  )[0]!.count

interface ThreadPage {
  threads: Array<{ threadId: string; accountId: string; folderId: string; subject: string }>
  nextCursor: string | null
}

describe("the unread badge", () => {
  test("counts unread inbox mail of the person's accounts only", async () => {
    harness = await startHarness({
      imap: {
        inbox: [
          ...inbox(3),
          { raw: raw({ id: "read@example.org", subject: "Read" }), flags: ["\\Seen"] },
        ],
      },
    })
    const h = harness
    const accountId = await h.connectAccount()
    await eventually(async () => (await messageCount(h)) === 4)
    expect(await h.json(h.host.call(h.alice, "GET", "/unread"))).toEqual({
      count: 3,
      byAccount: [{ accountId, count: 3 }],
    })
    expect(await h.json(h.host.call(h.bob, "GET", "/unread"))).toEqual({ count: 0, byAccount: [] })
  })
})

describe("a refused action", () => {
  test("is undone and announced with what was refused", async () => {
    harness = await startHarness({ imap: { inbox: inbox(1) } })
    const h = harness
    const accountId = await h.connectAccount()
    await eventually(async () => (await messageCount(h)) === 1)
    const [archive] = (await h.host
      .sql`select id from component_mail.folders where path = 'Archive'`) as Array<{ id: string }>
    // Another client removes the folder; moving there is refused.
    const other = await h.otherClient()
    await other.mailboxDelete("Archive")
    await other.logout()
    const [message] = (await h.host.sql`select id from component_mail.messages`) as Array<{
      id: string
    }>
    await h.json(
      h.host.call(h.alice, "POST", "/messages/actions", {
        body: { messageIds: [message!.id], action: "move", folderId: archive!.id },
      }),
    )
    await eventually(() =>
      h.host.published.some(
        (entry) =>
          entry.topic === "mail.folders" &&
          (entry.data as { refused?: unknown }).refused !== undefined,
      ),
    )
    const event = h.host.published.find(
      (entry) =>
        entry.topic === "mail.folders" &&
        (entry.data as { refused?: unknown }).refused !== undefined,
    )!
    expect(event.userId).toBe(h.alice.id)
    expect(event.data).toMatchObject({
      accountId,
      refused: { action: "move", messageIds: [message!.id] },
    })
    const [shown] = (await h.host.sql`select f.path from component_mail.messages m
                                      join component_mail.folders f on f.id = m.view_folder_id`) as Array<{
      path: string
    }>
    expect(shown!.path).toBe("INBOX")
  })
})

describe("paths that name a message", () => {
  test("lead to the message in its thread", async () => {
    harness = await startHarness({ imap: { inbox: inbox(1) } })
    const h = harness
    await h.connectAccount()
    await eventually(async () => (await messageCount(h)) === 1)
    h.imap.deliver("INBOX", raw({ id: "new@example.org", subject: "New" }))
    await eventually(() => h.host.sentNotifications.length === 1, 10_000)
    const [row] = (await h.host.sql`select id, thread_id from component_mail.messages
                                    where subject = 'New'`) as Array<{
      id: string
      thread_id: string
    }>
    expect(h.host.sentNotifications[0]!.path).toBe(`/thread/${row!.thread_id}?message=${row!.id}`)
    const hits = await h.host.searchProvider()({ userId: h.alice.id, text: "New", limit: 5 })
    expect(hits.map((hit) => hit.path)).toContain(`/thread/${row!.thread_id}?message=${row!.id}`)
  })
})

describe("the unified inbox", () => {
  test("lists every account's inbox in stable pages, and nothing of another person", async () => {
    harness = await startHarness({ imap: { inbox: inbox(5) } })
    const h = harness
    const first = await h.connectAccount()
    const second = await h.connectAccount(h.alice, { email: "alice2@mail.test", username: USER })
    await eventually(async () => (await messageCount(h)) === 10)
    const seen: Array<string> = []
    let cursor: string | null = null
    do {
      const query: string = cursor === null ? "" : `&cursor=${cursor}`
      const page: ThreadPage = await h.json<ThreadPage>(
        h.host.call(h.alice, "GET", `/threads?role=inbox&limit=3${query}`),
      )
      seen.push(...page.threads.map((thread) => `${thread.accountId}:${thread.threadId}`))
      cursor = page.nextCursor
      // A message arriving meanwhile does not shift the pages after it.
      if (seen.length === 3)
        h.imap.deliver("INBOX", raw({ id: "late@example.org", subject: "Late" }))
    } while (cursor !== null)
    expect(seen).toHaveLength(10)
    expect(new Set(seen).size).toBe(10)
    expect(new Set(seen.map((entry) => entry.split(":")[0]))).toEqual(new Set([first, second]))
    const bobs = await h.json<ThreadPage>(h.host.call(h.bob, "GET", "/threads?role=inbox"))
    expect(bobs.threads).toEqual([])
    expect((await h.host.call(h.alice, "GET", "/threads?role=nope")).status).toBe(400)
  })
})

const from = (name: string, address: string, n: number) => ({
  raw: raw({ id: `${address}${n}@x.org`, subject: `From ${name}`, from: `${name} <${address}>` }),
})

describe("contacts", () => {
  test("come from the person's own mail, most used first, and from nobody else's", async () => {
    harness = await startHarness({
      imap: {
        inbox: [
          from("Carol Jones", "carol@example.org", 1),
          from("Carol Jones", "carol@example.org", 2),
          from("Dan", "dan@example.org", 1),
        ],
      },
    })
    const h = harness
    h.imap.deliver(
      "Sent",
      raw({ id: "sent@x.org", subject: "To Erin", from: USER, to: "Erin Ray <erin@example.org>" }),
      ["\\Seen"],
    )
    h.imap.deliver(
      "Junk",
      raw({ id: "spam@x.org", subject: "Win", from: "Spam <spam@example.org>" }),
    )
    await h.connectAccount()
    await eventually(async () => (await messageCount(h)) === 5)
    type Contacts = { contacts: Array<{ name: string; address: string; source: string }> }
    const all = await h.json<Contacts>(h.host.call(h.alice, "GET", "/contacts"))
    expect(all.contacts).toEqual([
      { name: "Carol Jones", address: "carol@example.org", source: "mail" },
      { name: "Dan", address: "dan@example.org", source: "mail" },
      { name: "Erin Ray", address: "erin@example.org", source: "mail" },
    ])
    const byName = await h.json<Contacts>(h.host.call(h.alice, "GET", "/contacts?q=ray"))
    expect(byName.contacts.map((contact) => contact.address)).toEqual(["erin@example.org"])
    const byAddress = await h.json<Contacts>(h.host.call(h.alice, "GET", "/contacts?q=da"))
    expect(byAddress.contacts.map((contact) => contact.address)).toEqual(["dan@example.org"])
    expect((await h.json<Contacts>(h.host.call(h.bob, "GET", "/contacts"))).contacts).toEqual([])
  })
})

describe("search operators", () => {
  test("narrow the search, and see only the person's mail", async () => {
    harness = await startHarness({
      imap: {
        inbox: [
          {
            raw: raw({
              id: "a@x.org",
              subject: "Quarterly numbers",
              from: "Carol <carol@example.org>",
              text: "the budget is final",
            }),
            internaldate: new Date("2024-03-10T12:00:00Z"),
          },
          {
            raw: raw({
              id: "b@x.org",
              subject: "Lunch",
              from: "Dan <dan@example.org>",
              text: "final budget talk at noon",
            }),
            flags: ["\\Seen", "\\Flagged"],
            internaldate: new Date("2024-05-01T12:00:00Z"),
          },
          { raw: withParts("c@x.org", "Report"), internaldate: new Date("2024-06-01T12:00:00Z") },
        ],
      },
    })
    const h = harness
    h.imap.deliver(
      "Sent",
      raw({ id: "s@x.org", subject: "Hello Erin", from: USER, to: "erin@example.org" }),
      ["\\Seen"],
    )
    await h.connectAccount()
    await eventually(async () => (await messageCount(h)) === 4)
    const search = async (q: string, user = h.alice) =>
      (
        await h.json<{ messages: Array<{ subject: string }> }>(
          h.host.call(user, "GET", `/search?q=${encodeURIComponent(q)}`),
        )
      ).messages
        .map((message) => message.subject)
        .toSorted()
    expect(await search("from:carol")).toEqual(["Quarterly numbers"])
    expect(await search('subject:"quarterly num"')).toEqual(["Quarterly numbers"])
    expect(await search("to:erin")).toEqual(["Hello Erin"])
    expect(await search("is:starred")).toEqual(["Lunch"])
    expect(await search("is:unread in:inbox")).toEqual(["Quarterly numbers", "Report"])
    expect(await search("has:attachment")).toEqual(["Report"])
    expect(await search("in:sent")).toEqual(["Hello Erin"])
    expect(await search("after:2024-04-01 before:2024-05-02")).toEqual(["Lunch"])
    expect(await search('"budget is final"')).toEqual(["Quarterly numbers"])
    expect(await search("budget final")).toEqual(["Lunch", "Quarterly numbers"])
    expect(await search("nosuch:thing")).toEqual([])
    expect(await search("from:carol", h.bob)).toEqual([])
  })
})

const policyFor = async (h: Harness, id: string, headers: Record<string, string>) =>
  (await h.host.call(h.alice, "GET", `/messages/${id}/document`, { headers })).headers.get(
    "content-security-policy",
  ) ?? ""

describe("the message document", () => {
  test("keeps the app's origin only in the app's own frame, and never runs anything", async () => {
    harness = await startHarness({ imap: { inbox: inbox(1) } })
    const h = harness
    await h.connectAccount()
    await eventually(async () => (await messageCount(h)) === 1)
    const [message] = (await h.host.sql`select id from component_mail.messages`) as Array<{
      id: string
    }>
    const framed = await policyFor(h, message!.id, {
      "sec-fetch-dest": "iframe",
      "sec-fetch-site": "same-origin",
    })
    const direct = await policyFor(h, message!.id, {
      "sec-fetch-dest": "document",
      "sec-fetch-site": "none",
    })
    const elsewhere = await policyFor(h, message!.id, {
      "sec-fetch-dest": "iframe",
      "sec-fetch-site": "cross-site",
    })
    expect(framed).toContain(
      "sandbox allow-same-origin allow-popups allow-popups-to-escape-sandbox",
    )
    for (const policy of [direct, elsewhere]) {
      expect(policy).toContain("sandbox allow-popups allow-popups-to-escape-sandbox")
      expect(policy).not.toContain("allow-same-origin")
    }
    for (const policy of [framed, direct, elsewhere]) {
      for (const part of [
        "script-src 'none'",
        "object-src 'none'",
        "base-uri 'none'",
        "form-action 'none'",
        "frame-ancestors 'self'",
      ]) {
        expect(policy).toContain(part)
      }
      expect(policy).not.toMatch(/allow-scripts|allow-forms|allow-top-navigation|connect-src/)
    }
  })

  test("marks quotes for folding and keeps nothing that names or retargets", async () => {
    const html = [
      '<base href="https://evil.example/">',
      '<p id="app" name="app" class="mail-quote note">Hello</p>',
      '<a href="https://example.org/" target="_top" ping="https://evil.example/" name="x" id="y">link</a>',
      '<blockquote type="cite">quoted</blockquote>',
      '<div class="gmail_quote">gmail</div>',
      '<div class="yahoo_quoted">yahoo</div>',
      '<div id="divRplyFwdMsg">outlook</div>',
    ].join("")
    harness = await startHarness({
      imap: { inbox: [{ raw: raw({ id: "q@x.org", subject: "Quotes", html }) }] },
    })
    const h = harness
    await h.connectAccount()
    await eventually(async () => (await messageCount(h)) === 1)
    const [message] = (await h.host.sql`select id from component_mail.messages`) as Array<{
      id: string
    }>
    const document = await (
      await h.host.call(h.alice, "GET", `/messages/${message!.id}/document`)
    ).text()
    const body = document.slice(document.indexOf("<body>"))
    expect(body).not.toMatch(/<base|\sid=|\sname=|ping=|target="_top"/)
    expect(body).toContain('<p class="note">Hello</p>')
    expect(body).toContain(
      '<a href="https://example.org/" target="_blank" rel="noopener noreferrer">link</a>',
    )
    expect(body.match(/mail-quote/g)).toHaveLength(4)
    expect(body).toContain('<div class="gmail_quote mail-quote">gmail</div>')
    expect(body).toContain('<blockquote type="cite" class="mail-quote">quoted</blockquote>')
  })
})

const authenticated = (id: string, sender: string, results: string) =>
  [
    `Authentication-Results: mx.mail.test; ${results}`,
    "Received: from mx.sender.com by mx.mail.test; Mon, 1 Jan 2024 00:00:00 +0000",
    raw({
      id,
      subject: id,
      from: sender,
      html: '<p>hi</p><img src="https://images.sender.com/a.png">',
    }),
  ].join("\r\n")

describe("images per sender", () => {
  test("load by the person's choice only for senders the server verified", async () => {
    harness = await startHarness({
      imap: {
        inbox: [
          {
            raw: authenticated(
              "good@x.org",
              "Ann <ann@sender.com>",
              "dmarc=pass header.from=sender.com",
            ),
          },
          {
            raw: authenticated(
              "forged@x.org",
              "Ann <ann@sender.com>",
              "dmarc=fail header.from=sender.com",
            ),
          },
        ],
      },
    })
    const h = harness
    await h.connectAccount()
    await eventually(async () => (await messageCount(h)) === 2)
    const idOf = async (subject: string) =>
      (
        (await h.host
          .sql`select id from component_mail.messages where subject = ${subject}`) as Array<{
          id: string
        }>
      )[0]!.id
    type Shown = {
      message: {
        imagesAllowed: boolean
        sender: { address: string; verified: boolean; imagesAlways: boolean }
      }
    }
    const good = await idOf("good@x.org")
    const forged = await idOf("forged@x.org")
    expect(
      (await h.json<Shown>(h.host.call(h.alice, "GET", `/messages/${good}`))).message.sender,
    ).toEqual({
      address: "ann@sender.com",
      verified: true,
      imagesAlways: false,
    })
    expect((await h.host.call(h.alice, "POST", `/messages/${forged}/sender-images`)).status).toBe(
      409,
    )
    expect((await h.host.call(h.bob, "POST", `/messages/${good}/sender-images`)).status).toBe(404)
    expect((await h.host.call(h.alice, "POST", `/messages/${good}/sender-images`)).status).toBe(204)
    const shownGood = await h.json<Shown>(h.host.call(h.alice, "GET", `/messages/${good}`))
    expect(shownGood.message.imagesAllowed).toBe(true)
    // The same From address, unverified, still asks.
    const shownForged = await h.json<Shown>(h.host.call(h.alice, "GET", `/messages/${forged}`))
    expect(shownForged.message.imagesAllowed).toBe(false)
    expect(await h.json(h.host.call(h.alice, "GET", "/senders/images"))).toEqual({
      addresses: ["ann@sender.com"],
    })
    expect(await h.json(h.host.call(h.bob, "GET", "/senders/images"))).toEqual({ addresses: [] })
    await h.host.call(h.alice, "DELETE", "/senders/images?address=ann@sender.com")
    expect(
      (await h.json<Shown>(h.host.call(h.alice, "GET", `/messages/${good}`))).message.imagesAllowed,
    ).toBe(false)
  })
})

describe("account preferences", () => {
  test("signature, remote images and the composer's limits", async () => {
    harness = await startHarness({
      imap: { inbox: [{ raw: authenticated("img@x.org", "Ann <ann@sender.com>", "spf=pass") }] },
    })
    const h = harness
    const accountId = await h.connectAccount()
    await eventually(async () => (await messageCount(h)) === 1)
    type Accounts = {
      accounts: Array<{ signature: string; remoteImages: string }>
      limits: { attachmentBytes: number; recipients: number; undoMs: number }
    }
    const patched = await h.json<{ account: { signature: string; remoteImages: string } }>(
      h.host.call(h.alice, "PATCH", `/accounts/${accountId}`, {
        body: { signature: "Ann\r\n\u202eevil\u0000 Lee", remoteImages: "always" },
      }),
    )
    expect(patched.account).toMatchObject({ signature: "Ann\nevil Lee", remoteImages: "always" })
    const listed = await h.json<Accounts>(h.host.call(h.alice, "GET", "/accounts"))
    expect(listed.limits).toEqual({
      attachmentBytes: 25 * 1024 * 1024,
      recipients: 100,
      undoMs: 300,
    })
    const [message] = (await h.host.sql`select id from component_mail.messages`) as Array<{
      id: string
    }>
    type Shown = { message: { imagesAllowed: boolean } }
    expect(
      (await h.json<Shown>(h.host.call(h.alice, "GET", `/messages/${message!.id}`))).message
        .imagesAllowed,
    ).toBe(true)
    expect(
      (await h.json<Shown>(h.host.call(h.alice, "GET", `/messages/${message!.id}?images=block`)))
        .message.imagesAllowed,
    ).toBe(false)
    expect(
      (await h.host.call(h.bob, "PATCH", `/accounts/${accountId}`, { body: { signature: "x" } }))
        .status,
    ).toBe(404)
  })
})

describe("member contacts", () => {
  test("show a member's address only where the app shows it, or the person's mail has it", async () => {
    harness = await startHarness({
      imap: {
        inbox: [
          { raw: raw({ id: "q@x.org", subject: "Hi", from: "Someone <quinn@example.test>" }) },
        ],
      },
    })
    const h = harness
    const quinn = { ...member("quinn"), name: "Quinn Ray" }
    const zed = { ...member("zed"), name: "Zed Ray" }
    const admin = member("dora", "admin")
    for (const person of [quinn, zed, admin]) h.host.people.add(person)
    await h.connectAccount()
    await eventually(async () => (await messageCount(h)) === 1)
    type Contacts = { contacts: Array<{ name: string; address: string; source: string }> }
    // Alice may not see members' addresses; she knows Quinn's from her mail, not Zed's.
    const forAlice = await h.json<Contacts>(h.host.call(h.alice, "GET", "/contacts?q=ray"))
    expect(forAlice.contacts).toEqual([
      { name: "Quinn Ray", address: "quinn@example.test", source: "member" },
    ])
    expect(JSON.stringify(forAlice)).not.toContain("zed@")
    // Searching by a hidden address finds nobody.
    expect(
      (await h.json<Contacts>(h.host.call(h.alice, "GET", "/contacts?q=zed@"))).contacts,
    ).toEqual([])
    // The admin sees every address in the app, so in Mail too.
    const forAdmin = await h.json<Contacts>(h.host.call(admin, "GET", "/contacts?q=ray"))
    expect(forAdmin.contacts.map((contact) => contact.address).toSorted()).toEqual([
      "quinn@example.test",
      "zed@example.test",
    ])
  })
})

// Header dates run backwards against the INTERNALDATEs.
const receivedOn = (day: number) => new Date(Date.UTC(2024, 0, day, 12))

const dated = (id: string, receivedDay: number, headerDay: number, inReplyTo?: string) => ({
  raw: raw({
    id,
    subject: inReplyTo === undefined ? id : `Re: a`,
    date: new Date(Date.UTC(2023, 11, headerDay, 12)),
    text: "orderly",
    ...(inReplyTo === undefined ? {} : { inReplyTo, references: ["a"] }),
  }),
  internaldate: receivedOn(receivedDay),
})

describe("list order", () => {
  test("follows when the server received each message, not the Date header", async () => {
    harness = await startHarness({
      imap: {
        inbox: [
          dated("a", 1, 30),
          dated("b", 2, 20, "a"),
          dated("c", 3, 10, "a"),
          dated("s1", 4, 5),
          dated("s2", 5, 1),
        ],
      },
    })
    const h = harness
    await h.connectAccount()
    await eventually(async () => (await messageCount(h)) === 5)
    const [inboxFolder] = (await h.host
      .sql`select id from component_mail.folders where path = 'INBOX'`) as Array<{
      id: string
    }>
    const idOf = new Map(
      (
        (await h.host.sql`select id, message_id from component_mail.messages`) as Array<{
          id: string
          message_id: string
        }>
      ).map((row) => [row.id, row.message_id]),
    )
    type Summary = { id: string; threadId: string; receivedAt: string }
    const ids = (messages: Array<Summary>) => messages.map((entry) => idOf.get(entry.id))
    const listed = await h.json<{ messages: Array<Summary> }>(
      h.host.call(h.alice, "GET", `/folders/${inboxFolder!.id}/messages`),
    )
    expect(ids(listed.messages)).toEqual(["s2", "s1", "c", "b", "a"])
    const threads = await h.json<{ threads: Array<{ latest: Summary }> }>(
      h.host.call(h.alice, "GET", `/folders/${inboxFolder!.id}/threads`),
    )
    expect(ids(threads.threads.map((thread) => thread.latest))).toEqual(["s2", "s1", "c"])
    const thread = await h.json<{ messages: Array<Summary> }>(
      h.host.call(h.alice, "GET", `/threads/${threads.threads[2]!.latest.threadId}`),
    )
    expect(ids(thread.messages)).toEqual(["a", "b", "c"])
    const found = await h.json<{ messages: Array<Summary> }>(
      h.host.call(h.alice, "GET", "/search?q=orderly"),
    )
    expect(ids(found.messages)).toEqual(["s2", "s1", "c", "b", "a"])
  })
})
