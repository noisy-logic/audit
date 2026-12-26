/**
 * One test (or a few) per finding of the security review, each failing without its fix. Numbers
 * refer to the review's findings.
 */
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test"
import { connect as tcpConnect, createServer } from "node:net"
import type { FetchMessageObject, ImapFlow } from "imapflow"
import { classify } from "../src/accounts/connect.ts"
import { applyLocally, ConnectionLost, flushActions } from "../src/actions.ts"
import { sanitizeMailHtml } from "../src/html/sanitize.ts"
import { htmlText } from "../src/mail/parse.ts"
import { DEFAULT_LIMITS } from "../src/options.ts"
import { accountById } from "../src/store/accounts.ts"
import { folderById } from "../src/store/folders.ts"
import { syncFolder } from "../src/sync/sync.ts"
import { withParts } from "./support/fixtures.ts"
import { BASIC_PLUGINS, eventually, MAIL_ADDRESS, raw, USER } from "./support/servers.ts"
import { ACCOUNT_BODY, type Harness, startHarness } from "./support/setup.ts"

// Real IMAP and SMTP servers and a database per test.
setDefaultTimeout(30_000)

let harness: Harness | null = null

afterEach(async () => {
  await harness?.close()
  harness = null
})

const inbox = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    raw: raw({ id: `m${index + 1}@example.org`, subject: `Message ${index + 1}` }),
  }))

interface Row {
  readonly id: string
  readonly uid: string | number
  readonly subject: string
  readonly folder: string
  readonly hidden: boolean
  readonly body_fetched: boolean
}

const rows = async (h: Harness): Promise<Array<Row>> =>
  (await h.host.sql`select m.id, m.uid, m.subject, f.path as folder, m.hidden, m.body_fetched
                     from component_mail.messages m join component_mail.folders f on f.id = m.view_folder_id
                     order by f.path, m.uid`) as Array<Row>

const firstAccount = async (h: Harness) => {
  const [row] = (await h.host.sql`select id from component_mail.accounts`) as Array<{ id: string }>
  return (await accountById(h.host.db, row!.id))!
}

const folderNamed = async (h: Harness, path: string) => {
  const [row] = (await h.host
    .sql`select id from component_mail.folders where path = ${path}`) as Array<{
    id: string
  }>
  return (await folderById(h.host.db, row!.id))!
}

const deps = (h: Harness) => ({ db: h.host.db, limits: DEFAULT_LIMITS, log: h.host.log })

/** Connects an account and waits for the inbox; the component's own sessions then stop. */
const syncedThenStopped = async (h: Harness, count: number) => {
  await h.connectAccount()
  await eventually(
    async () => (await rows(h)).filter((row) => row.folder === "INBOX").length === count,
  )
  await h.deactivate()
}

/** An IMAP client that answers like `client` would, with parts replaced. */
const fakeClient = (overrides: Record<string, unknown>): ImapFlow =>
  ({
    usable: true,
    enabled: new Set<string>(),
    capabilities: new Map<string, boolean>([
      ["UIDPLUS", true],
      ["MOVE", true],
    ]),
    getMailboxLock: async () => ({ release: () => {} }),
    fetchAll: async () => [],
    fetch: async function* () {},
    ...overrides,
  }) as unknown as ImapFlow

const meta = (uid: number, size: number): FetchMessageObject => ({
  seq: uid,
  uid,
  size,
  flags: new Set(),
  internalDate: new Date(),
  envelope: { subject: `Hostile ${uid}`, messageId: `<hostile${uid}@example.org>` },
  bodyStructure: { type: "text/plain", part: "1" },
})

describe("1. the secret name", () => {
  test("is one the host accepts, so an account can be connected", async () => {
    harness = await startHarness()
    const id = await harness.connectAccount()
    expect([...harness.host.secretValues.keys()]).toContain(`account:${id}:password`)
  })
})

describe("2. a message the database would refuse", () => {
  test("with NUL bytes and a huge vocabulary is stored, and the folder keeps syncing", async () => {
    const nul = [
      `From: =?UTF-8?Q?N=00ul?= <nul@example.org>`,
      `To: ${USER}`,
      "Subject: =?UTF-8?Q?Zero=00Byte?=",
      "Message-ID: <nul@example.org>",
      "MIME-Version: 1.0",
      'Content-Type: text/plain; charset=utf-8; name="a.txt"',
      "Content-Transfer-Encoding: base64",
      "",
      Buffer.from("before\u0000after").toString("base64"),
    ].join("\r\n")
    const alphabet = "абвгдеёжзийклмнопрстуфхцчшщъыьэюя"
    let words = ""
    for (let index = 0; words.length < 524_000; index++) {
      let word = ""
      for (let n = index + 1; n > 0; n = Math.floor(n / alphabet.length)) {
        word += alphabet[n % alphabet.length]
      }
      words += `${word} `
    }
    harness = await startHarness({
      imap: {
        inbox: [
          { raw: nul },
          { raw: raw({ id: "huge@example.org", subject: "Huge", text: words }) },
          { raw: raw({ id: "after@example.org", subject: "After" }) },
        ],
      },
      mail: { limits: { syncBodyBytes: 4 * 1024 * 1024 } },
    })
    const h = harness
    await h.connectAccount()
    await eventually(async () => (await rows(h)).length === 3, 15_000)
    const stored = await rows(h)
    expect(stored.map((row) => row.subject)).toEqual(["ZeroByte", "Huge", "After"])
    expect(stored.every((row) => row.body_fetched)).toBe(true)
  })
})

describe("3. HTML-only mail", () => {
  test("turns into text in linear time", () => {
    const started = performance.now()
    htmlText("<br".repeat(170_000))
    expect(performance.now() - started).toBeLessThan(1_000)
  })
})

describe("4. sending through a passing outage", () => {
  test("keeps trying with backoff and sends once, beyond the host's own retries", async () => {
    harness = await startHarness({ imap: { inbox: inbox(1) } })
    const h = harness
    const accountId = await h.connectAccount()
    h.servers.smtp.failNext = 3
    const created = await h.json<{ draft: { id: string } }>(
      h.host.call(h.alice, "POST", "/drafts", {
        body: { accountId, to: [{ address: "bob@example.org" }], subject: "Later", text: "x" },
      }),
    )
    await h.json(h.host.call(h.alice, "POST", `/drafts/${created.draft.id}/send`))
    await eventually(async () => {
      const errors = await h.host.runJobs()
      // The job never fails: each attempt schedules the next itself.
      expect(errors).toEqual([])
      return h.servers.smtp.received.length === 1
    }, 20_000)
    const [row] = (await h.host
      .sql`select state, attempts from component_mail.drafts where id = ${created.draft.id}`) as Array<{
      state: string
      attempts: number
    }>
    expect(row).toEqual({ state: "sent", attempts: 4 })
  })

  test("gives up after the last attempt and tells the person", async () => {
    harness = await startHarness({
      imap: { inbox: inbox(1) },
      mail: { limits: { sendAttempts: 2 } },
    })
    const h = harness
    const accountId = await h.connectAccount()
    h.servers.smtp.failNext = 10
    const created = await h.json<{ draft: { id: string } }>(
      h.host.call(h.alice, "POST", "/drafts", {
        body: { accountId, to: [{ address: "bob@example.org" }], subject: "Never", text: "x" },
      }),
    )
    await h.json(h.host.call(h.alice, "POST", `/drafts/${created.draft.id}/send`))
    await eventually(async () => {
      await h.host.runJobs()
      const [row] = (await h.host
        .sql`select state from component_mail.drafts where id = ${created.draft.id}`) as Array<{
        state: string
      }>
      return row!.state === "failed"
    })
    expect(h.host.sentNotifications).toContainEqual(
      expect.objectContaining({
        title: "A message was not sent",
        path: `/compose/${created.draft.id}`,
      }),
    )
  })

  test("a queued message whose job was lost is sent by the scheduled sync", async () => {
    harness = await startHarness({ imap: { inbox: inbox(1) } })
    const h = harness
    const accountId = await h.connectAccount()
    const created = await h.json<{ draft: { id: string } }>(
      h.host.call(h.alice, "POST", "/drafts", {
        body: { accountId, to: [{ address: "bob@example.org" }], subject: "Lost", text: "x" },
      }),
    )
    await h.json(h.host.call(h.alice, "POST", `/drafts/${created.draft.id}/send`))
    h.host.jobQueue.length = 0
    await h.host.sql`update component_mail.drafts set send_at = now() - interval '5 minutes'`
    await h.host.jobs.enqueue("sync", null)
    await eventually(async () => {
      await h.host.runJobs()
      return h.servers.smtp.received.length === 1
    })
  })
})

describe("5. a DNS outage", () => {
  test("is a passing failure: the account is retried and recovers", async () => {
    harness = await startHarness({ imap: { inbox: inbox(1) } })
    const h = harness
    await h.connectAccount()
    await eventually(async () => (await rows(h)).length === 1)
    h.host.dns.delete("imap.mail.test")
    h.imap.dropConnections()
    await eventually(async () => {
      const [row] = (await h.host.sql`select state from component_mail.accounts`) as Array<{
        state: string
      }>
      return row!.state === "unreachable"
    })
    h.host.dns.set("imap.mail.test", [MAIL_ADDRESS])
    h.imap.deliver("INBOX", raw({ id: "back@example.org", subject: "Back" }))
    await eventually(async () => (await rows(h)).some((row) => row.subject === "Back"), 10_000)
    const [row] = (await h.host.sql`select state from component_mail.accounts`) as Array<{
      state: string
    }>
    expect(row!.state).toBe("ok")
  })

  test("a refused account is tried again by the scheduled sync after a while", async () => {
    harness = await startHarness({ imap: { inbox: inbox(1) } })
    const h = harness
    await h.connectAccount()
    await eventually(async () => (await rows(h)).length === 1)
    await h.host.sql`update component_mail.accounts set state = 'host_not_allowed',
                       state_changed_at = now() - interval '2 hours'`
    await h.host.jobs.enqueue("sync", null)
    await h.host.runJobs()
    await eventually(async () => {
      const [row] = (await h.host.sql`select state from component_mail.accounts`) as Array<{
        state: string
      }>
      return row!.state === "ok"
    })
  })

  test("a login refused as unavailable is not a wrong password", () => {
    const busy = Object.assign(new Error("Try later"), {
      authenticationFailed: true,
      serverResponseCode: "UNAVAILABLE",
    })
    expect(classify("imap", busy).code).toBe("unreachable")
    const wrong = Object.assign(new Error("Nope"), { authenticationFailed: true })
    expect(classify("imap", wrong).code).toBe("auth_failed")
  })
})

describe("6. a refused search", () => {
  test("throws instead of deleting the stored folder", async () => {
    harness = await startHarness({ imap: { inbox: inbox(3) } })
    const h = harness
    await syncedThenStopped(h, 3)
    const folder = await folderNamed(h, "INBOX")
    const client = fakeClient({
      mailbox: { path: "INBOX", uidValidity: folder.uidvalidity, uidNext: 4, exists: 3 },
      search: async () => false,
    })
    await expect(syncFolder(deps(h), client, await firstAccount(h), folder)).rejects.toThrow()
    expect(await rows(h)).toHaveLength(3)
  })
})

describe("7. an abandoned download", () => {
  test("lets the account go after the idle limit", async () => {
    harness = await startHarness({
      imap: { inbox: [{ raw: withParts() }] },
      mail: { timings: { streamIdleMs: 300 } },
    })
    const h = harness
    await h.connectAccount()
    await eventually(
      async () => (await h.host.sql`select 1 from component_mail.attachments`).length === 2,
    )
    const [message] = (await h.host.sql`select id from component_mail.messages`) as Array<{
      id: string
    }>
    const [file] = (await h.host
      .sql`select id from component_mail.attachments where not inline`) as Array<{
      id: string
    }>
    // Nobody reads this answer.
    const download = await h.host.call(
      h.alice,
      "GET",
      `/messages/${message!.id}/attachments/${file!.id}`,
    )
    expect(download.status).toBe(200)
    await h.json(
      h.host.call(h.alice, "POST", "/messages/actions", {
        body: { messageIds: [message!.id], action: "star" },
      }),
    )
    await eventually(() =>
      (h.imap.server.getMailbox("INBOX").messages[0]?.flags ?? []).includes("\\Flagged"),
    )
  })
})

describe("8. actions on a failing connection", () => {
  test("stay queued when the connection drops", async () => {
    harness = await startHarness({ imap: { inbox: inbox(1) } })
    const h = harness
    await syncedThenStopped(h, 1)
    const [message] = await rows(h)
    await applyLocally(h.host.db, h.alice.id, [message!.id], "delete", undefined)
    const client = fakeClient({
      mailbox: { uidValidity: (await folderNamed(h, "INBOX")).uidvalidity },
      messageMove: async function (this: { usable: boolean }) {
        this.usable = false
        return false
      },
    })
    await expect(flushActions(deps(h), client, await firstAccount(h))).rejects.toBeInstanceOf(
      ConnectionLost,
    )
    expect(await h.host.sql`select 1 from component_mail.pending_actions`).toHaveLength(1)
    expect((await rows(h)).map((row) => row.folder)).toEqual(["Trash"])
  })

  test("are undone locally when the server refuses them", async () => {
    harness = await startHarness({ imap: { inbox: inbox(1) } })
    const h = harness
    await syncedThenStopped(h, 1)
    const [message] = await rows(h)
    await applyLocally(h.host.db, h.alice.id, [message!.id], "archive", undefined)
    const client = fakeClient({
      mailbox: { uidValidity: (await folderNamed(h, "INBOX")).uidvalidity },
      messageMove: async () => false,
    })
    await flushActions(deps(h), client, await firstAccount(h))
    expect(await h.host.sql`select 1 from component_mail.pending_actions`).toHaveLength(0)
    expect((await rows(h)).map((row) => row.folder)).toEqual(["INBOX"])
  })
})

describe("9. a second action on a message still being moved", () => {
  test("acts where the first one left it", async () => {
    harness = await startHarness({ imap: { inbox: inbox(1) } })
    const h = harness
    await syncedThenStopped(h, 1)
    const [message] = await rows(h)
    const inboxFolder = await folderNamed(h, "INBOX")
    await applyLocally(h.host.db, h.alice.id, [message!.id], "archive", undefined)
    await applyLocally(h.host.db, h.alice.id, [message!.id], "move", inboxFolder.id)
    await applyLocally(h.host.db, h.alice.id, [message!.id], "star", undefined)
    const client = await h.otherClient()
    try {
      await flushActions(deps(h), client, await firstAccount(h))
    } finally {
      await client.logout()
    }
    expect(h.imap.server.getMailbox("Archive").messages).toHaveLength(0)
    const [onServer] = h.imap.server.getMailbox("INBOX").messages
    expect(onServer?.flags).toContain("\\Flagged")
    expect((await rows(h)).map((row) => row.folder)).toEqual(["INBOX"])
  })
})

describe("10. deleting on a server without UIDPLUS", () => {
  test("never expunges messages another client marked deleted", async () => {
    harness = await startHarness({ imap: { inbox: inbox(3), plugins: BASIC_PLUGINS } })
    const h = harness
    await h.connectAccount()
    await eventually(
      async () => (await rows(h)).filter((row) => row.folder === "INBOX").length === 3,
    )
    const other = await h.otherClient()
    const lock = await other.getMailboxLock("INBOX")
    await other.messageFlagsAdd("3", ["\\Deleted"], { uid: true })
    lock.release()
    await other.logout()
    const [first] = (await rows(h)).filter((row) => row.folder === "INBOX")
    await h.json(
      h.host.call(h.alice, "POST", "/messages/actions", {
        body: { messageIds: [first!.id], action: "delete" },
      }),
    )
    await eventually(async () => (await rows(h)).some((row) => row.folder === "Trash"))
    const [trashed] = (await rows(h)).filter((row) => row.folder === "Trash")
    await h.json(
      h.host.call(h.alice, "POST", "/messages/actions", {
        body: { messageIds: [trashed!.id], action: "delete" },
      }),
    )
    await eventually(
      async () => (await h.host.sql`select 1 from component_mail.pending_actions`).length === 0,
    )
    await eventually(() =>
      (h.imap.server.getMailbox("Trash").messages[0]?.flags ?? []).includes("\\Deleted"),
    )
    expect(h.imap.server.getMailbox("INBOX").messages).toHaveLength(3)
  })
})

/** Queues a message to `to` from the harness's account; returns the draft id. */
const send = async (h: Harness, to: ReadonlyArray<string>) => {
  const [account] = (await h.host.sql`select id from component_mail.accounts`) as Array<{
    id: string
  }>
  const created = await h.json<{ draft: { id: string } }>(
    h.host.call(h.alice, "POST", "/drafts", {
      body: {
        accountId: account!.id,
        to: to.map((address) => ({ address })),
        subject: "S",
        text: "x",
      },
    }),
  )
  await h.json(h.host.call(h.alice, "POST", `/drafts/${created.draft.id}/send`))
  return created.draft.id
}

describe("11 and 12. what SMTP says about a message", () => {
  test("a lost answer after the message was handed over leaves it unknown, not sent again", async () => {
    harness = await startHarness({ imap: { inbox: inbox(1) } })
    const h = harness
    await h.connectAccount()
    h.servers.smtp.dropNext = 1
    const draftId = await send(h, ["bob@example.org"])
    await eventually(async () => {
      await h.host.runJobs()
      const [row] = (await h.host
        .sql`select state from component_mail.drafts where id = ${draftId}`) as Array<{
        state: string
      }>
      return row!.state === "unknown"
    })
    await h.host.runJobs({ ignoreDelay: true })
    await h.host.jobs.enqueue("sync", null)
    await h.host.runJobs({ ignoreDelay: true })
    expect(h.servers.smtp.received).toHaveLength(1)
    expect(h.host.sentNotifications.map((entry) => entry.title)).toContain(
      "A message may not have been sent",
    )
  })

  test("recipients refused at RCPT are recorded and the sender told", async () => {
    harness = await startHarness({ imap: { inbox: inbox(1) } })
    const h = harness
    await h.connectAccount()
    h.servers.smtp.refuse.add("gone@example.org")
    const draftId = await send(h, ["bob@example.org", "gone@example.org"])
    await eventually(async () => {
      await h.host.runJobs()
      return h.servers.smtp.received.length === 1
    })
    const draft = await h.json<{ draft: { state: string; rejected: Array<string> } }>(
      h.host.call(h.alice, "GET", `/drafts/${draftId}`),
    )
    expect(draft.draft).toMatchObject({ state: "sent", rejected: ["gone@example.org"] })
    expect(h.host.sentNotifications).toContainEqual(
      expect.objectContaining({ title: "Some recipients did not get a message" }),
    )
  })
})

describe("13. removing an account", () => {
  test("while its connection is still being made leaves no connection behind", async () => {
    // A slow network: every connection to the IMAP server waits before it is passed on.
    const slow = createServer((socket) => {
      socket.pause()
      setTimeout(() => {
        const upstream = tcpConnect(harness!.imap.port, "127.0.0.1", () => {
          socket.pipe(upstream).pipe(socket)
          socket.resume()
        })
        upstream.on("error", () => socket.destroy())
        socket.on("error", () => upstream.destroy())
      }, 600)
    })
    await new Promise<void>((resolve) => slow.listen(0, "127.0.0.1", resolve))
    const slowPort = (slow.address() as { port: number }).port
    try {
      harness = await startHarness({
        imap: { inbox: inbox(1) },
        mail: {
          dial: (address, port) =>
            port === 993
              ? { host: "127.0.0.1", port: slowPort }
              : harness!.servers.dial(address, port),
        },
      })
      const h = harness
      const accountId = await h.connectAccount()
      // The session is connecting through the slow network now.
      await Bun.sleep(100)
      await h.json(h.host.call(h.alice, "DELETE", `/accounts/${accountId}`))
      await Bun.sleep(1_500)
      expect(h.imap.server.connections.size).toBe(0)
    } finally {
      slow.close()
    }
  })
})

describe("14. a member who is no longer active", () => {
  test("loses the connection, the image links and queued mail at once", async () => {
    harness = await startHarness({ imap: { inbox: [{ raw: withParts() }] } })
    const h = harness
    const accountId = await h.connectAccount()
    await eventually(
      async () => (await h.host.sql`select 1 from component_mail.attachments`).length === 2,
    )
    const [message] = (await h.host.sql`select id from component_mail.messages`) as Array<{
      id: string
    }>
    const { message: shown } = await h.json<{ message: { document: string } }>(
      h.host.call(h.alice, "GET", `/messages/${message!.id}`),
    )
    const cid = /hooks\/mail(\/cid\?t=[^"]+)"/.exec(shown.document)?.[1]
    const created = await h.json<{ draft: { id: string } }>(
      h.host.call(h.alice, "POST", "/drafts", {
        body: { accountId, to: [{ address: "bob@example.org" }], subject: "Late", text: "x" },
      }),
    )
    await h.json(h.host.call(h.alice, "POST", `/drafts/${created.draft.id}/send`))

    h.host.people.remove(h.alice.id)
    await h.host.emit({
      type: "MembersChanged",
      entityId: null,
      projectId: null,
      actorId: null,
      data: { userId: h.alice.id },
    })
    await eventually(() => h.imap.server.connections.size === 0)
    expect((await h.host.callHook("GET", cid!)).status).toBe(404)
    await Bun.sleep(400)
    await h.host.runJobs({ ignoreDelay: true })
    expect(h.servers.smtp.received).toHaveLength(0)
  })
})

describe("15. changing an account's servers", () => {
  test("needs the password again", async () => {
    harness = await startHarness()
    const h = harness
    const accountId = await h.connectAccount()
    h.host.dns.set("imap.attacker.test", [MAIL_ADDRESS])
    const answer = await h.host.call(h.alice, "PATCH", `/accounts/${accountId}`, {
      body: { imap: { host: "imap.attacker.test", port: 993 } },
    })
    expect(answer.status).toBe(400)
    expect(h.host.resolved).not.toContain("imap.attacker.test")
  })
})

describe("16. a server that lies about sizes", () => {
  test("never gets more than the body limit into memory or storage", async () => {
    harness = await startHarness({ imap: { inbox: inbox(1) } })
    const h = harness
    await syncedThenStopped(h, 1)
    const folder = await folderNamed(h, "INBOX")
    const requested: Array<unknown> = []
    const client = fakeClient({
      mailbox: { path: "INBOX", uidValidity: folder.uidvalidity, uidNext: 4, exists: 3 },
      search: async () => [1, 2, 3],
      fetchAll: async (range: string, query: { envelope?: boolean }) =>
        query.envelope === true ? [meta(2, 100), meta(3, 100)] : [],
      fetch: async function* (_range: string, query: { source: unknown }) {
        requested.push(query.source)
        for (const uid of [2, 3]) {
          yield { uid, seq: uid, source: Buffer.alloc(DEFAULT_LIMITS.syncBodyBytes + 10, 65) }
        }
      },
    })
    await syncFolder(deps(h), client, await firstAccount(h), folder)
    expect(requested).toEqual([{ maxLength: DEFAULT_LIMITS.syncBodyBytes + 1 }])
    const hostile = (await rows(h)).filter((row) => row.subject.startsWith("Hostile"))
    expect(hostile.map((row) => row.body_fetched)).toEqual([false, false])
  })
})

describe("17. files over the limit", () => {
  test("fail instead of arriving cut short", async () => {
    harness = await startHarness({
      imap: { inbox: [{ raw: withParts() }] },
      mail: { limits: { messageBytes: 10, draftAttachmentBytes: 10 } },
    })
    const h = harness
    await h.connectAccount()
    await eventually(
      async () => (await h.host.sql`select 1 from component_mail.attachments`).length === 2,
    )
    const [message] = (await h.host.sql`select id from component_mail.messages`) as Array<{
      id: string
    }>
    const [file] = (await h.host
      .sql`select id from component_mail.attachments where not inline`) as Array<{
      id: string
    }>
    const download = await h.host.call(
      h.alice,
      "GET",
      `/messages/${message!.id}/attachments/${file!.id}`,
    )
    await expect(download.arrayBuffer()).rejects.toThrow()
    const forward = await h.host.call(h.alice, "POST", "/drafts", {
      body: { reply: { messageId: message!.id, mode: "forward" } },
    })
    expect(forward.status).toBe(413)
    expect(await h.host.sql`select 1 from component_mail.drafts`).toHaveLength(0)
  })
})

describe("18. crafted HTML", () => {
  test("a malformed cid: reference does not stop the message opening", () => {
    const result = sanitizeMailHtml(
      `<p>hi</p><img src="cid:%">`,
      { cid: () => null, remote: () => null },
      "https://app.example.test/hooks/mail/",
    )
    expect(result.body).toContain("<p>hi</p>")
  })

  test("deep nesting is handled without recursion, quickly", () => {
    const started = performance.now()
    const result = sanitizeMailHtml(
      `${"<b>".repeat(170_000)}x<style>${"a{".repeat(50_000)}</style>`,
      { cid: () => null, remote: () => null },
      "https://app.example.test/hooks/mail/",
    )
    expect(result.textFallback).toBe(false)
    expect(performance.now() - started).toBeLessThan(5_000)
  })
})

describe("19. an upload that lands after Send", () => {
  test("is refused", async () => {
    harness = await startHarness()
    const h = harness
    const accountId = await h.connectAccount()
    const created = await h.json<{ draft: { id: string } }>(
      h.host.call(h.alice, "POST", "/drafts", {
        body: { accountId, to: [{ address: "bob@example.org" }] },
      }),
    )
    const body = Promise.withResolvers<void>()
    const upload = h.host.call(
      h.alice,
      "POST",
      `/drafts/${created.draft.id}/attachments?filename=slow.txt`,
      {
        stream: new ReadableStream({
          async start(controller) {
            controller.enqueue(new TextEncoder().encode("first half "))
            await body.promise
            controller.enqueue(new TextEncoder().encode("second half"))
            controller.close()
          },
        }),
      },
    )
    await Bun.sleep(100)
    await h.json(h.host.call(h.alice, "POST", `/drafts/${created.draft.id}/send`))
    body.resolve()
    expect((await upload).status).toBe(409)
    expect(await h.host.sql`select 1 from component_mail.draft_attachments`).toHaveLength(0)
  })
})

describe("20. new-mail notifications", () => {
  test("are for the inbox only and fit the host's limits", async () => {
    harness = await startHarness({ imap: { inbox: inbox(1) } })
    const h = harness
    await h.connectAccount()
    await eventually(async () => (await rows(h)).length === 1)
    h.imap.deliver("Junk", raw({ id: "spam@example.org", subject: "Spam" }))
    h.imap.deliver(
      "INBOX",
      raw({
        id: "long@example.org",
        subject: "Long name",
        from: `${"N".repeat(300)} <n@example.org>`,
      }),
    )
    const [account] = (await h.host.sql`select id from component_mail.accounts`) as Array<{
      id: string
    }>
    await h.json(h.host.call(h.alice, "POST", `/accounts/${account!.id}/sync`))
    await eventually(async () => (await rows(h)).length === 3)
    await eventually(() => h.host.sentNotifications.length > 0)
    await Bun.sleep(200)
    expect(h.host.sentNotifications.map((entry) => entry.body)).toEqual(["Long name"])
    expect(h.host.sentNotifications[0]!.title).toHaveLength(200)
  })
})

describe("21. signed image links", () => {
  test("carry their token in the query, which the host does not log", async () => {
    harness = await startHarness({ imap: { inbox: [{ raw: withParts() }] } })
    const h = harness
    await h.connectAccount()
    await eventually(
      async () => (await h.host.sql`select 1 from component_mail.attachments`).length === 2,
    )
    const [message] = (await h.host.sql`select id from component_mail.messages`) as Array<{
      id: string
    }>
    const { message: shown } = await h.json<{ message: { document: string } }>(
      h.host.call(h.alice, "GET", `/messages/${message!.id}?images=allow`),
    )
    const links = [...shown.document.matchAll(/src="(https:\/\/app\.example\.test\/hooks[^"]+)"/g)]
    expect(links.length).toBe(2)
    for (const [, link] of links)
      expect(new URL(link!).pathname).toMatch(/^\/hooks\/mail\/(cid|img)$/)
  })
})

describe("22. servers found through SRV records", () => {
  test("are not sent the password before the person confirms them", async () => {
    harness = await startHarness({
      mail: {
        discovery: {
          mx: async () => [],
          srv: async (name) =>
            name === "_imaps._tcp.mail.test"
              ? [{ name: "imap.mail.test", port: 993 }]
              : name === "_submissions._tcp.mail.test"
                ? [{ name: "smtp.mail.test", port: 465 }]
                : [],
        },
      },
    })
    const h = harness
    const answer = await h.host.call(h.alice, "POST", "/accounts", {
      body: { email: ACCOUNT_BODY.email, password: ACCOUNT_BODY.password },
    })
    expect(answer.status).toBe(422)
    expect(((await answer.json()) as { error: { code: string } }).error.code).toBe(
      "confirm_settings",
    )
    expect(h.host.resolved).toEqual([])
  })
})

describe("request bodies", () => {
  test("are cut at the limit whatever Content-Length says", async () => {
    harness = await startHarness()
    const h = harness
    const big = new TextEncoder().encode(`{"email":"${"a".repeat(7 * 1024 * 1024)}"}`)
    const answer = await h.host.call(h.alice, "POST", "/accounts", {
      stream: new ReadableStream({
        start(controller) {
          controller.enqueue(big)
          controller.close()
        },
      }),
      headers: { "content-type": "application/json", "content-length": "10" },
    })
    expect(answer.status).toBe(413)
  })
})
