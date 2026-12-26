import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test"
import type { ImapFlow, MailboxObject } from "imapflow"
import { DEFAULT_LIMITS } from "../src/options.ts"
import { accountById } from "../src/store/accounts.ts"
import { folderByRole } from "../src/store/folders.ts"
import { type SyncDeps, syncFolder } from "../src/sync/sync.ts"
import { BASIC_PLUGINS, eventually, PASSWORD, raw, USER } from "./support/servers.ts"
import { type Harness, startHarness } from "./support/setup.ts"

// Real IMAP and SMTP servers, a database per test and reconnect backoff: slower than unit tests.
setDefaultTimeout(30_000)

let harness: Harness | null = null

afterEach(async () => {
  await harness?.close()
  harness = null
})

const inbox = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    raw: raw({
      id: `m${index + 1}@example.org`,
      subject: `Message ${index + 1}`,
      date: new Date(Date.UTC(2026, 0, index + 1)),
    }),
  }))

interface Row {
  id: string
  uid: string | number | null
  subject: string
  seen: boolean
  flagged: boolean
  folder: string
  message_id: string
}

const rows = async (h: Harness): Promise<Array<Row>> =>
  (await h.host.sql`select m.id, m.uid, m.subject, m.seen, m.flagged, f.path as folder, m.message_id
                     from component_mail.messages m join component_mail.folders f on f.id = m.view_folder_id
                     where not m.hidden
                     order by f.path, m.uid`) as Array<Row>

const folderId = async (h: Harness, path: string): Promise<string> => {
  const [row] = (await h.host
    .sql`select id from component_mail.folders where path = ${path}`) as Array<{
    id: string
  }>
  return row!.id
}

const syncNow = async (h: Harness, accountId: string) => {
  await h.json(h.host.call(h.alice, "POST", `/accounts/${accountId}/sync`))
}

describe("accounts", () => {
  test("are tested before saving and keep the password only in secrets", async () => {
    harness = await startHarness()
    const h = harness
    const refused = await h.host.call(h.alice, "POST", "/accounts", {
      body: {
        email: USER,
        password: "wrong password",
        imap: { host: "imap.mail.test", port: 993 },
        smtp: { host: "smtp.mail.test", port: 465 },
      },
    })
    expect(refused.status).toBe(422)
    expect(((await refused.json()) as { error: { code: string } }).error.code).toBe(
      "imap_auth_failed",
    )
    expect(await h.host.sql`select * from component_mail.accounts`).toHaveLength(0)

    const created = await h.host.call(h.alice, "POST", "/accounts", {
      body: {
        email: USER,
        password: PASSWORD,
        imap: { host: "imap.mail.test", port: 993 },
        smtp: { host: "smtp.mail.test", port: 587 },
      },
    })
    const text = await created.text()
    expect(created.status).toBe(201)
    expect(text).not.toContain(PASSWORD)
    const { account } = JSON.parse(text)
    expect(account).toMatchObject({
      email: USER,
      imap: { host: "imap.mail.test", port: 993, security: "tls" },
      smtp: { host: "smtp.mail.test", port: 587, security: "starttls" },
      state: "ok",
    })
    expect([...h.host.secretValues.values()]).toContain(PASSWORD)
    await eventually(
      async () =>
        (await rows(h)).length >= 0 &&
        (await h.host.sql`select 1 from component_mail.folders`).length > 0,
    )
    const dump = JSON.stringify(
      await h.host.sql`select row_to_json(t) as r from (select * from component_mail.accounts) t`,
    )
    expect(dump).not.toContain(PASSWORD)
    expect(JSON.stringify(h.host.logs)).not.toContain(PASSWORD)
    expect(JSON.stringify(h.host.trailEntries)).not.toContain(PASSWORD)
    expect(JSON.stringify(await h.json(h.host.call(h.alice, "GET", "/accounts")))).not.toContain(
      PASSWORD,
    )

    await h.json(h.host.call(h.alice, "DELETE", `/accounts/${account.id}`))
    expect(h.host.secretValues.has(`account:${account.id}:password`)).toBe(false)
    expect(await h.host.sql`select * from component_mail.messages`).toHaveLength(0)
    expect(await h.host.sql`select * from component_mail.folders`).toHaveLength(0)
  })
})

describe("first sync", () => {
  test("stores the newest messages first, bounded, and loads older ones on demand", async () => {
    harness = await startHarness({
      imap: { inbox: inbox(12) },
      mail: { limits: { initialMessages: 5, syncChunk: 2 } },
    })
    const h = harness
    await h.connectAccount()
    await eventually(
      async () => (await rows(h)).filter((row) => row.folder === "INBOX").length === 5,
    )
    const inboxId = await folderId(h, "INBOX")
    const first = (await rows(h)).filter((row) => row.folder === "INBOX").map((row) => row.subject)
    expect(first).toEqual(["Message 8", "Message 9", "Message 10", "Message 11", "Message 12"])

    const older = await h.json<{ loaded: boolean; historyComplete: boolean }>(
      h.host.call(h.alice, "POST", `/folders/${inboxId}/older`, { body: { count: 4 } }),
    )
    expect(older).toEqual({ loaded: true, historyComplete: false })
    const rest = await h.json<{ loaded: boolean; historyComplete: boolean }>(
      h.host.call(h.alice, "POST", `/folders/${inboxId}/older`, { body: {} }),
    )
    expect(rest).toEqual({ loaded: true, historyComplete: true })
    const all = (await rows(h)).filter((row) => row.folder === "INBOX")
    expect(all.map((row) => Number(row.uid))).toEqual(
      Array.from({ length: 12 }, (_, index) => index + 1),
    )
  })

  test("resumes after a crash where it stopped", async () => {
    harness = await startHarness({
      imap: { inbox: inbox(6) },
      mail: { limits: { initialMessages: 6, syncChunk: 2 }, startSessions: false },
    })
    const h = harness
    const original = h.host.db.transaction
    let crashed = false
    // After the first chunk of the inbox the database is gone, as if the process died there:
    // every transaction fails until the test brings it back.
    ;(h.host.db as { transaction: typeof original }).transaction = async (run) => {
      const stored = (await h.host
        .sql`select count(*)::int as n from component_mail.messages`) as Array<{
        n: number
      }>
      if (crashed || stored[0]!.n >= 2) {
        crashed = true
        throw new Error("crash")
      }
      return original(run)
    }
    const accountId = await h.connectAccount()
    await eventually(() => crashed)
    const [folder] = (await h.host
      .sql`select low_uid, initial_done from component_mail.folders where path = 'INBOX'`) as Array<{
      low_uid: string
      initial_done: boolean
    }>
    expect({ low: Number(folder!.low_uid), done: folder!.initial_done }).toEqual({
      low: 5,
      done: false,
    })
    expect((await rows(h)).map((row) => Number(row.uid))).toEqual([5, 6])
    ;(h.host.db as { transaction: typeof original }).transaction = original
    await syncNow(h, accountId)
    await eventually(
      async () => (await rows(h)).filter((row) => row.folder === "INBOX").length === 6,
    )
    const all = (await rows(h))
      .filter((row) => row.folder === "INBOX")
      .map((row) => Number(row.uid))
    expect(all).toEqual([1, 2, 3, 4, 5, 6])
  })
})

for (const [name, plugins] of [
  ["with CONDSTORE, MOVE and UIDPLUS", undefined],
  ["on a plain IMAP4rev1 server", BASIC_PLUGINS],
] as const) {
  describe(`incremental sync ${name}`, () => {
    test("brings new mail, server flag changes and deletions; notifies for the inbox only", async () => {
      harness = await startHarness({
        imap: { inbox: inbox(3), ...(plugins === undefined ? {} : { plugins }) },
      })
      const h = harness
      const accountId = await h.connectAccount()
      await eventually(async () => (await rows(h)).length === 3)
      expect(h.host.sentNotifications).toHaveLength(0)

      h.imap.deliver(
        "INBOX",
        raw({ id: "new@example.org", subject: "Fresh news", from: "Carol <carol@example.org>" }),
      )
      h.imap.deliver("Projects", raw({ id: "proj@example.org", subject: "Elsewhere" }))
      await eventually(async () => (await rows(h)).some((row) => row.subject === "Fresh news"))
      await syncNow(h, accountId)
      await eventually(async () => (await rows(h)).some((row) => row.subject === "Elsewhere"))
      await eventually(() => h.host.sentNotifications.length > 0)
      expect(h.host.sentNotifications).toEqual([
        {
          userId: h.alice.id,
          title: "Carol",
          body: "Fresh news",
          path: expect.stringMatching(/^\/thread\/[0-9a-f-]{36}\?message=[0-9a-f-]{36}$/),
          groupKey: `mail:${accountId}:inbox`,
        },
      ])
      for (const event of h.host.published) {
        expect(JSON.stringify(event.data)).not.toContain("Fresh news")
        expect(JSON.stringify(event.data)).not.toContain("carol")
      }

      const other = await h.otherClient()
      const lock = await other.getMailboxLock("INBOX")
      await other.messageFlagsAdd("1", ["\\Seen", "\\Flagged"], { uid: true })
      await other.messageDelete("2", { uid: true })
      lock.release()
      await other.logout()
      await syncNow(h, accountId)
      await eventually(async () => {
        const inboxRows = (await rows(h)).filter((row) => row.folder === "INBOX")
        return inboxRows.length === 3 && inboxRows[0]!.seen && inboxRows[0]!.flagged
      })
      const subjects = (await rows(h))
        .filter((row) => row.folder === "INBOX")
        .map((row) => row.subject)
      expect(subjects).toEqual(["Message 1", "Message 3", "Fresh news"])
    })

    test("applies actions locally first, then on the server, and moves round trip", async () => {
      harness = await startHarness({
        imap: { inbox: inbox(3), ...(plugins === undefined ? {} : { plugins }) },
      })
      const h = harness
      await h.connectAccount()
      await eventually(async () => (await rows(h)).length === 3)
      const [one, two] = (await rows(h)).filter((row) => row.folder === "INBOX")

      await h.json(
        h.host.call(h.alice, "POST", "/messages/actions", {
          body: { messageIds: [one!.id], action: "read" },
        }),
      )
      expect((await rows(h)).find((row) => row.id === one!.id)?.seen).toBe(true)
      await h.json(
        h.host.call(h.alice, "POST", "/messages/actions", {
          body: { messageIds: [two!.id], action: "archive" },
        }),
      )
      expect((await rows(h)).find((row) => row.id === two!.id)?.folder).toBe("Archive")

      await eventually(() => {
        const server = h.imap.server
        return (
          server.getMailbox("Archive").messages.length === 1 &&
          // Without MOVE and UIDPLUS the original stays, marked deleted: never a plain EXPUNGE.
          server
            .getMailbox("INBOX")
            .messages.filter((message) => !message.flags.includes("\\Deleted")).length === 2 &&
          (server.getMailbox("INBOX").messages[0]?.flags ?? []).includes("\\Seen")
        )
      })
      await eventually(async () => {
        const archived = (await rows(h)).filter((row) => row.folder === "Archive")
        return archived.length === 1 && archived[0]!.uid !== null
      })
      const archived = (await rows(h)).filter((row) => row.folder === "Archive")
      expect(archived[0]!.message_id).toBe("m2@example.org")
      expect(
        (await rows(h)).filter((row) => row.folder === "INBOX").map((row) => row.subject),
      ).toEqual(["Message 1", "Message 3"])
    })
  })
}

describe("a pass under concurrent changes", () => {
  test("keeps the modseq it fetched from, so a flag change reported during the pass is fetched next time", async () => {
    harness = await startHarness({ imap: { inbox: inbox(3) } })
    const h = harness
    const accountId = await h.connectAccount()
    await eventually(async () => (await rows(h)).length === 3)
    // Its own sessions stop: the passes below are the only ones.
    await h.deactivate()
    const sql = h.host.sql
    const deps: SyncDeps = {
      db: {
        query: async (text, params = []) => sql.unsafe(text, [...params]),
        transaction: (run) =>
          sql.begin((tx) =>
            run({ query: async (text, params = []) => tx.unsafe(text, [...params]) }),
          ),
      },
      limits: DEFAULT_LIMITS,
      log: { info: () => {}, warn: () => {}, error: () => {} },
    }
    const change = async (uid: string, flag: string) => {
      const other = await h.otherClient()
      const lock = await other.getMailboxLock("INBOX")
      await other.messageFlagsAdd(uid, [flag], { uid: true })
      lock.release()
      await other.logout()
    }

    const client = await h.otherClient()
    await change("3", "\\Seen")
    // Another client flags message 1 right after this pass fetched the changes, and the server's
    // report of it reaches the connection before the pass ends.
    let raced = false
    const racing = new Proxy(client, {
      get: (target, property) => {
        if (property === "fetchAll" && !raced) {
          return async (...args: Parameters<ImapFlow["fetchAll"]>) => {
            const fetched = await target.fetchAll(...args)
            raced = true
            const before = (target.mailbox as MailboxObject).highestModseq
            await change("1", "\\Flagged")
            await target.noop()
            expect((target.mailbox as MailboxObject).highestModseq).not.toBe(before)
            return fetched
          }
        }
        const value = Reflect.get(target, property, target) as unknown
        return typeof value === "function" ? value.bind(target) : value
      },
    })
    const pass = async (on: ImapFlow) => {
      const account = (await accountById(deps.db, accountId))!
      const folder = (await folderByRole(deps.db, accountId, "inbox"))!
      await syncFolder(deps, on, account, folder)
    }
    await pass(racing)
    expect(raced).toBe(true)
    await pass(client)
    await client.logout()
    const inboxRows = (await rows(h)).filter((row) => row.folder === "INBOX")
    expect(inboxRows.map((row) => [row.subject, row.seen, row.flagged])).toEqual([
      ["Message 1", false, true],
      ["Message 2", false, false],
      ["Message 3", true, false],
    ])
  })
})

describe("a move on a server that does not report new UIDs", () => {
  test("sent by an inbox pass, is found in its folder by that same pass", async () => {
    harness = await startHarness({ imap: { inbox: inbox(3), plugins: BASIC_PLUGINS } })
    const h = harness
    await h.connectAccount()
    // The first full pass is over, Archive included: nothing else will sync Archive by itself.
    await eventually(
      async () =>
        (await h.host.sql`select 1 from component_mail.accounts where last_sync_at is not null`)
          .length === 1,
    )
    const [one, two] = (await rows(h)).filter((row) => row.folder === "INBOX")

    // Reads of pending actions from here on: the second waits until the test lets it go, the
    // third is reported.
    const db = h.host.db as { query: typeof h.host.db.query }
    const query = db.query.bind(db)
    const reached = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const third = Promise.withResolvers<void>()
    let reads = 0
    db.query = (async (text: string, params?: ReadonlyArray<unknown>) => {
      if (text.includes("kind, data from pending_actions")) {
        reads++
        if (reads === 2) {
          reached.resolve()
          await release.promise
        }
        if (reads === 3) third.resolve()
      }
      return query(text, params)
    }) as typeof db.query

    // The person opens a message, which marks it read. Sending that (the first read) makes the
    // server echo the flag in the inbox, so an inbox pass starts and reads the pending actions.
    await h.json(
      h.host.call(h.alice, "POST", "/messages/actions", {
        body: { messageIds: [one!.id], action: "read" },
      }),
    )
    await reached.promise
    // Meanwhile they archive another one: its own flush queues behind that inbox pass, which
    // sends the move.
    await h.json(
      h.host.call(h.alice, "POST", "/messages/actions", {
        body: { messageIds: [two!.id], action: "archive" },
      }),
    )
    release.resolve()
    // The archive's own flush starts (the third read) only once the inbox pass has ended.
    await third.promise
    expect(h.imap.server.getMailbox("Archive").messages).toHaveLength(1)
    const archived = (await rows(h)).filter((row) => row.folder === "Archive")
    expect(archived.map((row) => [row.message_id, row.uid === null])).toEqual([
      ["m2@example.org", false],
    ])
  })
})

describe("conflicts", () => {
  test("resolve in the server's favour", async () => {
    harness = await startHarness({ imap: { inbox: inbox(3) } })
    const h = harness
    await h.connectAccount()
    await eventually(
      async () => (await rows(h)).filter((row) => row.folder === "INBOX").length === 3,
    )
    const [one, two] = (await rows(h)).filter((row) => row.folder === "INBOX")
    // Meanwhile another client deletes the first message and the Projects folder.
    const other = await h.otherClient()
    const lock = await other.getMailboxLock("INBOX")
    await other.messageDelete("1", { uid: true })
    lock.release()
    await other.logout()
    h.imap.server.deleteMailbox("Projects")
    const projects = await folderId(h, "Projects")

    // Live sync may notice either deletion first; the action then finds nothing to act on.
    const act = async (body: Record<string, unknown>) => {
      const answer = await h.host.call(h.alice, "POST", "/messages/actions", { body })
      expect([200, 404]).toContain(answer.status)
    }
    await act({ messageIds: [one!.id], action: "archive" })
    await act({ messageIds: [two!.id], action: "move", folderId: projects })
    // The server refused the move into a folder it no longer has, and has no first message.
    await eventually(async () => {
      const all = await rows(h)
      return (
        all
          .filter((row) => row.folder === "INBOX")
          .map((row) => row.subject)
          .join() === "Message 2,Message 3" &&
        !all.some((row) => row.folder === "Archive" || row.folder === "Projects")
      )
    })
    await eventually(
      async () => (await h.host.sql`select 1 from component_mail.pending_actions`).length === 0,
    )
  })
})

describe("connection", () => {
  test("reconnects after a dropped connection and catches up", async () => {
    harness = await startHarness({ imap: { inbox: inbox(1) } })
    const h = harness
    await h.connectAccount()
    await eventually(async () => (await rows(h)).length === 1)
    h.imap.dropConnections()
    h.imap.deliver("INBOX", raw({ id: "after-drop@example.org", subject: "After the drop" }))
    await eventually(
      async () => (await rows(h)).some((row) => row.subject === "After the drop"),
      8000,
    )
    expect(h.host.logs.some((entry) => entry.message.includes("reconnecting"))).toBe(true)
  })

  test("refetches a folder whose UIDVALIDITY changed", async () => {
    harness = await startHarness({ imap: { inbox: inbox(2) } })
    const h = harness
    const accountId = await h.connectAccount()
    await eventually(async () => (await rows(h)).length === 2)
    const before = (await rows(h)).map((row) => row.id)
    const box = h.imap.server.getMailbox("INBOX")
    box.uidvalidity += 100
    box.messages.forEach((message, index) => {
      message.uid = 50 + index
    })
    box.uidnext = 52
    box.uid = 52
    h.imap.dropConnections()
    await Bun.sleep(100)
    await syncNow(h, accountId)
    await eventually(async () => (await rows(h)).some((row) => Number(row.uid) === 50))
    const after = await rows(h)
    expect(after.map((row) => Number(row.uid))).toEqual([50, 51])
    expect(after.map((row) => row.id).some((id) => before.includes(id))).toBe(false)
    expect(after.map((row) => row.subject)).toEqual(["Message 1", "Message 2"])
  })
})
