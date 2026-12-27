/**
 * Tests for the second review's findings (N1 to N11), each failing without its fix.
 */
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test"
import { createServer as tlsServer } from "node:tls"
import type { FetchMessageObject, ImapFlow, MessageStructureObject } from "imapflow"
import { openImap } from "../src/accounts/connect.ts"
import { applyLocally, ConnectionLost, flushActions } from "../src/actions.ts"
import { DEFAULT_LIMITS } from "../src/options.ts"
import { accountById } from "../src/store/accounts.ts"
import { folderById } from "../src/store/folders.ts"
import { syncFolder } from "../src/sync/sync.ts"
import { withParts } from "./support/fixtures.ts"
import { BASIC_PLUGINS, CERT, eventually, KEY, MAIL_ADDRESS, raw, USER } from "./support/servers.ts"
import { type Harness, startHarness } from "./support/setup.ts"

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

const subjects = async (h: Harness, path = "INBOX") =>
  (
    (await h.host
      .sql`select m.subject from component_mail.messages m join component_mail.folders f on f.id = m.view_folder_id
                      where f.path = ${path} order by m.uid`) as Array<{ subject: string }>
  ).map((row) => row.subject)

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

const syncNow = async (h: Harness, accountId: string) => {
  await h.json(h.host.call(h.alice, "POST", `/accounts/${accountId}/sync`))
}

/** A message dated in the year -10000, which JavaScript parses and Postgres refuses. */
const outOfRange = (n: number) =>
  raw({ id: `old${n}@example.org`, subject: `Old ${n}` }).replace(
    /^Date: .*$/m,
    "Date: -010000-01-01T00:00:00Z",
  )

describe("N1. mail the database refuses", () => {
  test("a date outside years 1 to 9999 is stored without it", async () => {
    harness = await startHarness({ imap: { inbox: inbox(1) } })
    const h = harness
    const accountId = await h.connectAccount()
    await eventually(async () => (await subjects(h)).length === 1)
    for (let n = 0; n < 25; n++) h.imap.deliver("INBOX", outOfRange(n))
    h.imap.deliver("INBOX", raw({ id: "good@example.org", subject: "Good" }))
    await syncNow(h, accountId)
    await eventually(async () => (await subjects(h)).includes("Good"), 10_000)
    expect(await subjects(h)).toHaveLength(27)
  })

  test("a full chunk of refused messages is passed over and later mail still arrives", async () => {
    harness = await startHarness({ imap: { inbox: inbox(1) } })
    const h = harness
    const accountId = await h.connectAccount()
    await eventually(async () => (await subjects(h)).length === 1)
    await h.host.sql.unsafe(`
      create function component_mail.refuse_mail() returns trigger language plpgsql as $$
      begin
        if new.subject like 'Refused%' then raise exception 'refused'; end if;
        return new;
      end $$;
      create trigger refuse before insert on component_mail.messages
        for each row execute function component_mail.refuse_mail();`)
    for (let n = 0; n < DEFAULT_LIMITS.syncChunk; n++) {
      h.imap.deliver("INBOX", raw({ id: `r${n}@example.org`, subject: `Refused ${n}` }))
    }
    await syncNow(h, accountId)
    await eventually(async () => {
      const [folder] = (await h.host
        .sql`select top_uid from component_mail.folders where path = 'INBOX'`) as Array<{
        top_uid: string | number
      }>
      return Number(folder!.top_uid) === 26
    }, 10_000)
    h.imap.deliver("INBOX", raw({ id: "after@example.org", subject: "After" }))
    await syncNow(h, accountId)
    await eventually(async () => (await subjects(h)).includes("After"), 10_000)
  })

  test("a database that is down stops the pass instead of skipping mail", async () => {
    harness = await startHarness({ imap: { inbox: inbox(1) } })
    const h = harness
    await h.connectAccount()
    await eventually(async () => (await subjects(h)).length === 1)
    await h.deactivate()
    const folder = await folderNamed(h, "INBOX")
    const account = await firstAccount(h)
    const down = {
      ...h.host.db,
      query: async () => {
        throw new Error("connection refused")
      },
      transaction: async () => {
        throw new Error("connection refused")
      },
    }
    const client = fuzzClient(folder.uidvalidity!, [fuzzMeta(random(1), 2)])
    await expect(
      syncFolder({ ...deps(h), db: down }, client, account, { ...folder, initialDone: true }),
    ).rejects.toThrow()
  })

  test("fuzzed envelopes are all stored and the folder moves past them", async () => {
    harness = await startHarness({ imap: { inbox: inbox(1) } })
    const h = harness
    await h.connectAccount()
    await eventually(async () => (await subjects(h)).length === 1)
    await h.deactivate()
    const folder = await folderNamed(h, "INBOX")
    const next = random(20_240_601)
    const metas = Array.from({ length: 150 }, (_, index) => fuzzMeta(next, index + 2))
    const client = fuzzClient(folder.uidvalidity!, metas, next)
    await syncFolder(deps(h), client, await firstAccount(h), folder)
    const deleted = metas.filter((meta) => meta.flags?.has("\\Deleted") === true).length
    expect(await subjects(h)).toHaveLength(1 + metas.length - deleted)
    const [after] = (await h.host
      .sql`select top_uid from component_mail.folders where path = 'INBOX'`) as Array<{
      top_uid: string | number
    }>
    expect(Number(after!.top_uid)).toBe(metas.length + 1)
  })
})

/** A deterministic pseudo-random source (mulberry32). */
const random = (seed: number) => {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296
  }
}

const pick = <T>(next: () => number, items: ReadonlyArray<T>): T =>
  items[Math.floor(next() * items.length)]!

const DATES: ReadonlyArray<unknown> = [
  new Date(-8.64e15),
  new Date(8.64e15),
  new Date("-010000-01-01T00:00:00Z"),
  new Date("+010000-01-01T00:00:00Z"),
  new Date("0000-06-01T00:00:00Z"),
  new Date(Number.NaN),
  "garbage",
  "-271821-04-20T00:00:00Z",
  undefined,
  null,
  12,
  new Date("2024-02-29T12:00:00Z"),
]

const SIZES: ReadonlyArray<unknown> = [
  Number.NaN,
  -1,
  2 ** 31,
  2 ** 53,
  Number.POSITIVE_INFINITY,
  1e308,
  0,
  123,
  "12",
  undefined,
]

const strings = (next: () => number): string => {
  const pieces = [
    "\u0000",
    "\ud800",
    "\udfff",
    "😀",
    "😀".repeat(3000),
    "€".repeat(2000),
    "a".repeat(100_000),
    "\u202e",
    "\uffff",
    "\u0001\u001f\u007f",
    "%00",
    '\\"',
    "<>",
    "'; drop table messages; --",
    "İ".repeat(600),
    "",
  ]
  let value = ""
  const count = 1 + Math.floor(next() * 4)
  for (let index = 0; index < count; index++) value += pick(next, pieces)
  // A cut through a surrogate pair, sometimes.
  return next() < 0.3 ? value.slice(0, Math.max(1, value.length - 1)) : value
}

const addressList = (next: () => number): unknown =>
  pick(next, [
    undefined,
    null,
    "not a list",
    [null],
    Array.from({ length: Math.floor(next() * 300) }, () => ({
      name: strings(next),
      address: strings(next),
    })),
  ])

const structure = (next: () => number, depth: number): MessageStructureObject => {
  if (depth > 0 && next() < 0.5) {
    return {
      part: depth === 6 ? undefined : strings(next).slice(0, 50),
      type: "multipart/mixed",
      childNodes: Array.from({ length: 1 + Math.floor(next() * 3) }, () =>
        structure(next, depth - 1),
      ),
    } as MessageStructureObject
  }
  return {
    part: next() < 0.2 ? "9".repeat(5000) : "1",
    type: pick(next, ["image/png", "application/pdf", "x".repeat(1000), "text/plain"]),
    size: pick(next, SIZES) as number,
    encoding: pick(next, ["base64", "7bit", strings(next)]),
    id: next() < 0.5 ? `<${strings(next)}>` : undefined,
    disposition: pick(next, ["attachment", "inline", strings(next), undefined]),
    dispositionParameters: { filename: strings(next) },
    parameters: { name: strings(next) },
  } as MessageStructureObject
}

const fuzzMeta = (next: () => number, uid: number): FetchMessageObject => {
  const flags = new Set<string>()
  for (const flag of ["\\Seen", "\\Flagged", "\\Answered", "\\Draft", "\\Deleted", strings(next)]) {
    if (next() < 0.25) flags.add(flag)
  }
  const references = Array.from(
    { length: Math.floor(next() * 200) },
    () => `<${strings(next).slice(0, 700)}>`,
  ).join(" ")
  return {
    seq: uid,
    uid,
    size: pick(next, SIZES) as number,
    modseq: pick(next, [undefined, 1n, 2n ** 70n, -5n, 99_999_999_999_999_999_999n]),
    flags,
    internalDate: pick(next, DATES) as Date,
    envelope: {
      date: pick(next, DATES) as Date,
      subject: strings(next),
      messageId: pick(next, [
        undefined,
        `<${strings(next)}>`,
        `<${"a".repeat(5000)}@x>`,
        `<${"😀".repeat(400)}>`,
        strings(next),
      ]),
      inReplyTo: pick(next, [undefined, `<${strings(next)}>`, strings(next)]),
      from: addressList(next),
      to: addressList(next),
      cc: addressList(next),
      bcc: addressList(next),
      replyTo: addressList(next),
    } as FetchMessageObject["envelope"],
    bodyStructure: structure(next, 6),
    headers: Buffer.concat([
      Buffer.from(`References: ${references}\r\nIn-Reply-To: <${strings(next)}>\r\n`),
      Buffer.from([0xff, 0xfe, 0x00, 0xc3, 0x28, 0xa0, 0xa1, 0xe2, 0x28, 0xa1, 0x0d, 0x0a]),
    ]),
  }
}

/** A server whose folder holds `metas` above the one stored message; sources are noise. */
const fuzzClient = (
  uidValidity: bigint | number,
  metas: ReadonlyArray<FetchMessageObject>,
  next: () => number = random(7),
): ImapFlow => {
  const top = Math.max(1, ...metas.map((meta) => meta.uid))
  const inRange = (range: string) => {
    const wanted = new Set(range.split(",").map(Number))
    return metas.filter((meta) => wanted.has(meta.uid))
  }
  return {
    usable: true,
    enabled: new Set<string>(),
    capabilities: new Map<string, boolean>([
      ["UIDPLUS", true],
      ["MOVE", true],
    ]),
    mailbox: { path: "INBOX", uidValidity, uidNext: top + 1, exists: top },
    getMailboxLock: async () => ({ release: () => {} }),
    search: async () => [1, ...metas.map((meta) => meta.uid)],
    fetchAll: async (range: string, query: { envelope?: boolean }) =>
      query.envelope === true ? inRange(range) : [],
    fetch: async function* (range: string) {
      for (const meta of inRange(range)) {
        const noise = Buffer.from(Array.from({ length: 400 }, () => Math.floor(next() * 256)))
        const source = Buffer.concat([
          Buffer.from(
            `Subject: ${strings(next).slice(0, 200)}\r\nContent-Type: text/html; charset=${pick(next, ["utf-8", "x-unknown", "utf-16"])}\r\n\r\n`,
          ),
          noise,
          Buffer.from(strings(next).slice(0, 5000)),
        ])
        yield { uid: meta.uid, seq: meta.uid, source }
      }
    },
  } as unknown as ImapFlow
}

// ---------------------------------------------------------------------------------------------
// N2 and N3: a draft is never sent twice by Mail.

type Db = {
  query: (text: string, params?: ReadonlyArray<unknown>) => Promise<unknown>
  transaction: (run: (tx: { query: Db["query"] }) => Promise<unknown>) => Promise<unknown>
}

/**
 * From the first statement matching `pattern` on, every database call fails: the process died
 * there, as far as the database can tell. `revive` restores it.
 */
const crashOn = (h: Harness, pattern: RegExp) => {
  const db = h.host.db as unknown as Db
  const { query, transaction } = db
  const state = { crashed: false }
  const check = (text: string) => {
    if (!state.crashed && pattern.test(text)) state.crashed = true
    if (state.crashed) throw new Error("The process died")
  }
  db.query = async (text, params) => {
    check(text)
    return query(text, params)
  }
  db.transaction = async (run) => {
    if (state.crashed) throw new Error("The process died")
    return transaction((tx) =>
      run({
        query: async (text, params) => {
          check(text)
          return tx.query(text, params)
        },
      }),
    )
  }
  return {
    state,
    revive: () => {
      db.query = query
      db.transaction = transaction
    },
  }
}

interface DraftState {
  readonly state: string
  readonly sent_copy_done: boolean
}

const draftState = async (h: Harness, draftId: string): Promise<DraftState> => {
  const [row] = (await h.host
    .sql`select state, sent_copy_done from component_mail.drafts where id = ${draftId}`) as Array<DraftState>
  return row!
}

const queueDraft = async (h: Harness, accountId: string, subject = "Once") => {
  const created = await h.json<{ draft: { id: string } }>(
    h.host.call(h.alice, "POST", "/drafts", {
      body: { accountId, to: [{ address: "bob@example.org" }], subject, text: "x" },
    }),
  )
  await h.json(h.host.call(h.alice, "POST", `/drafts/${created.draft.id}/send`))
  return created.draft.id
}

const STEPS = [
  { step: "before talking to the server", pattern: /smtp_started_at = now\(\)/ },
  {
    step: "after starting, before the message left",
    pattern: /select filename, mime_type, content from draft_attachments/,
  },
  {
    step: "after the server accepted, before that was recorded",
    pattern: /set smtp_accepted_at = now\(\)/,
  },
  { step: "after recording acceptance, before 'sent'", pattern: /state = 'sent', lease_until/ },
  { step: "after 'sent', before filing in Sent", pattern: /set sent_copy_done = true/ },
] as const

/** What each crash must end in, per kind of Sent handling: state and messages the server got. */
const EXPECTED: Record<"append" | "provider", ReadonlyArray<readonly [string, number]>> = {
  append: [
    ["sent", 1],
    ["unknown", 0],
    ["unknown", 1],
    ["sent", 1],
    ["sent", 1],
  ],
  provider: [
    ["sent", 1],
    ["sent", 1],
    ["sent", 1],
    ["sent", 1],
    ["sent", 1],
  ],
}

describe("N2 and N3. a crash at each step of a send", () => {
  for (const sentCopy of ["append", "provider"] as const) {
    STEPS.forEach(({ step, pattern }, index) => {
      test(`${sentCopy}: ${step}`, async () => {
        harness = await startHarness({ imap: { inbox: inbox(1) } })
        const h = harness
        const accountId = await h.connectAccount(h.alice, { sentCopy })
        await eventually(
          async () =>
            (await h.host.sql`select 1 from component_mail.folders where role = 'sent'`).length ===
            1,
        )
        if (sentCopy === "provider") {
          // The provider files what it accepts.
          h.servers.smtp.onReceived = (message) => h.imap.deliver("Sent", message.raw, ["\\Seen"])
        }
        const crash = crashOn(h, pattern)
        const draftId = await queueDraft(h, accountId)
        await eventually(async () => {
          await h.host.runJobs()
          await Bun.sleep(20)
          return crash.state.crashed
        }, 10_000)
        // Filing in Sent runs outside the job; give it its moment to hit the crash too.
        await Bun.sleep(200)
        crash.revive()
        // The restart: the lease runs out, the scheduled sync finds the draft.
        await h.host.sql`update component_mail.drafts set lease_until = now() - interval '1 second'
                          where id = ${draftId} and state = 'sending'`
        await eventually(async () => {
          await h.host.jobs.enqueue("sync", null)
          await h.host.runJobs({ ignoreDelay: true })
          const now = await draftState(h, draftId)
          return now.state === "unknown" || (now.state === "sent" && now.sent_copy_done)
        }, 15_000)
        await h.host.runJobs({ ignoreDelay: true })
        const [state, received] = EXPECTED[sentCopy][index]!
        expect((await draftState(h, draftId)).state).toBe(state)
        expect(h.servers.smtp.received).toHaveLength(received)
        if (state === "sent") {
          await eventually(() => h.imap.server.getMailbox("Sent").messages.length >= 1)
          await Bun.sleep(100)
          expect(h.imap.server.getMailbox("Sent").messages).toHaveLength(1)
        }
      })
    })
  }
})

describe("N3. a send that does not end", () => {
  test("is cut off at the send deadline and left unknown, never sent again", async () => {
    harness = await startHarness({
      imap: { inbox: inbox(1) },
      mail: { timings: { sendDeadlineMs: 300 } },
    })
    const h = harness
    const accountId = await h.connectAccount()
    h.servers.smtp.hangNext = 1
    const draftId = await queueDraft(h, accountId)
    await eventually(async () => {
      await h.host.runJobs()
      return (await draftState(h, draftId)).state === "unknown"
    }, 10_000)
    await h.host.sql`update component_mail.drafts set lease_until = now() - interval '1 second'`
    await h.host.jobs.enqueue("sync", null)
    await h.host.runJobs({ ignoreDelay: true })
    expect(h.servers.smtp.received).toHaveLength(1)
  })

  test("ends when the job's signal aborts", async () => {
    harness = await startHarness({ imap: { inbox: inbox(1) } })
    const h = harness
    const accountId = await h.connectAccount()
    h.servers.smtp.hangNext = 1
    const draftId = await queueDraft(h, accountId)
    await Bun.sleep(400)
    const running = h.host.runJobs()
    await eventually(() => h.servers.smtp.received.length === 1)
    h.host.abortJobs()
    await running
    expect((await draftState(h, draftId)).state).toBe("unknown")
  })

  test("a run that lost its claim changes nothing", async () => {
    harness = await startHarness({ imap: { inbox: inbox(1) } })
    const h = harness
    const accountId = await h.connectAccount()
    h.servers.smtp.hangNext = 1
    const draftId = await queueDraft(h, accountId)
    await Bun.sleep(400)
    const running = h.host.runJobs()
    await eventually(() => h.servers.smtp.received.length === 1)
    // Another run took the draft over meanwhile.
    await h.host.sql`update component_mail.drafts set attempts = attempts + 1 where id = ${draftId}`
    h.host.abortJobs()
    await running
    expect((await draftState(h, draftId)).state).toBe("sending")
    expect(h.host.sentNotifications.map((entry) => entry.title)).not.toContain(
      "A message may not have been sent",
    )
  })
})

// ---------------------------------------------------------------------------------------------

describe("N7. a server that answers too slowly", () => {
  test("cannot hold a connection attempt open", async () => {
    harness = await startHarness()
    const h = harness
    // Greets, then answers every command with untagged noise and never completes it.
    const server = tlsServer({ key: KEY, cert: CERT }, (socket) => {
      socket.on("error", () => {})
      socket.write("* OK ready\r\n")
      const timer = setInterval(() => socket.write("* OK still here\r\n"), 50)
      socket.on("close", () => clearInterval(timer))
    })
    const { promise, resolve } = Promise.withResolvers<void>()
    server.listen(0, "127.0.0.1", resolve)
    await promise
    const port = (server.address() as { port: number }).port
    try {
      const started = Date.now()
      await expect(
        openImap(
          {
            net: h.host.net,
            greeting: "app.example.test",
            ca: [CERT],
            dial: (address) => ({ host: address === MAIL_ADDRESS ? "127.0.0.1" : address, port }),
          },
          { host: "imap.mail.test", port: 993 },
          { kind: "password", username: USER, password: "x" },
          { deadlineMs: 500 },
        ),
      ).rejects.toMatchObject({ code: "unreachable" })
      expect(Date.now() - started).toBeLessThan(3000)
    } finally {
      server.close()
    }
  })

  test("a request behind a long task gets 503 before the host's 504", async () => {
    harness = await startHarness({
      imap: {
        inbox: [
          { raw: withParts() },
          { raw: raw({ id: "later@example.org", subject: "Later", text: "y".repeat(5000) }) },
        ],
      },
      mail: {
        limits: { syncBodyBytes: 3000 },
        timings: { requestWaitMs: 300, streamIdleMs: 8000 },
      },
    })
    const h = harness
    await h.connectAccount()
    await eventually(async () => (await subjects(h)).length === 2)
    const [withFiles] = (await h.host.sql`select id from component_mail.messages
                                         where subject = 'Quarterly report'`) as Array<{
      id: string
    }>
    const [attachment] = (await h.host.sql`select id from component_mail.attachments
                                          where message_id = ${withFiles!.id} limit 1`) as Array<{
      id: string
    }>
    // A download nobody reads holds the account's connection.
    const download = await h.host.call(
      h.alice,
      "GET",
      `/messages/${withFiles!.id}/attachments/${attachment!.id}`,
    )
    expect(download.status).toBe(200)
    const [later] = (await h.host.sql`select id from component_mail.messages
                                     where subject = 'Later'`) as Array<{ id: string }>
    const started = Date.now()
    const answer = await h.host.call(h.alice, "GET", `/messages/${later!.id}`)
    expect(answer.status).toBe(503)
    expect(Date.now() - started).toBeLessThan(2000)
    await download.body?.cancel()
  })
})

describe("N8. moving and deleting without MOVE or UIDPLUS", () => {
  test("the person is told that deleted messages are only marked", async () => {
    harness = await startHarness({ imap: { inbox: inbox(1), plugins: BASIC_PLUGINS } })
    const h = harness
    const accountId = await h.connectAccount()
    await eventually(async () => (await subjects(h)).length === 1)
    const { accounts } = await h.json<{
      accounts: Array<{ id: string; deletesPermanently: boolean | null }>
    }>(h.host.call(h.alice, "GET", "/accounts"))
    expect(accounts.find((entry) => entry.id === accountId)?.deletesPermanently).toBe(false)
    const [message] = (await h.host.sql`select id from component_mail.messages`) as Array<{
      id: string
    }>
    await h.json(
      h.host.call(h.alice, "POST", "/messages/actions", {
        body: { messageIds: [message!.id], action: "delete" },
      }),
    )
    await eventually(async () => (await subjects(h, "Trash")).length === 1)
    const [trashed] = (await h.host.sql`select id from component_mail.messages`) as Array<{
      id: string
    }>
    const answer = await h.json<{ applied: number; markedOnly: number }>(
      h.host.call(h.alice, "POST", "/messages/actions", {
        body: { messageIds: [trashed!.id], action: "delete" },
      }),
    )
    expect(answer).toEqual({ applied: 1, markedOnly: 1 })
  })

  test("a COPY whose answer was lost is not copied again", async () => {
    harness = await startHarness({ imap: { inbox: inbox(1), plugins: BASIC_PLUGINS } })
    const h = harness
    await h.connectAccount()
    await eventually(async () => (await subjects(h)).length === 1)
    await h.deactivate()
    const [message] = (await h.host.sql`select id from component_mail.messages`) as Array<{
      id: string
    }>
    await applyLocally(h.host.db, h.alice.id, [message!.id], "archive", undefined)
    // The connection dies right after the COPY went through.
    const real = await h.otherClient()
    let dropped = false
    const dying = new Proxy(real, {
      get(target, property) {
        if (property === "messageFlagsAdd" && !dropped) {
          return async () => {
            dropped = true
            target.close()
            throw new Error("Connection closed")
          }
        }
        const value = Reflect.get(target, property, target) as unknown
        return typeof value === "function" ? value.bind(target) : value
      },
    })
    await expect(flushActions(deps(h), dying, await firstAccount(h))).rejects.toBeInstanceOf(
      ConnectionLost,
    )
    expect(h.imap.server.getMailbox("Archive").messages).toHaveLength(1)
    const again = await h.otherClient()
    try {
      await flushActions(deps(h), again, await firstAccount(h))
    } finally {
      await again.logout()
    }
    expect(h.imap.server.getMailbox("Archive").messages).toHaveLength(1)
    expect(await h.host.sql`select 1 from component_mail.pending_actions`).toHaveLength(0)
  })
})

describe("N9. filing in Sent for someone who left", () => {
  test("opens no connection and gives the copy up", async () => {
    harness = await startHarness({ imap: { inbox: inbox(1) } })
    const h = harness
    const accountId = await h.connectAccount()
    await eventually(
      async () =>
        (await h.host.sql`select 1 from component_mail.folders where role = 'sent'`).length === 1,
    )
    const created = await h.json<{ draft: { id: string } }>(
      h.host.call(h.alice, "POST", "/drafts", {
        body: { accountId, to: [{ address: "bob@example.org" }], subject: "Left", text: "x" },
      }),
    )
    await h.host.sql`update component_mail.drafts set state = 'sent', smtp_accepted_at = now(),
                                            sent_copy_done = false
                      where id = ${created.draft.id}`
    h.host.people.remove(h.alice.id)
    await h.host.jobs.enqueue("sync", null)
    await h.host.runJobs({ ignoreDelay: true })
    await eventually(async () => (await draftState(h, created.draft.id)).sent_copy_done)
    await Bun.sleep(200)
    expect(h.imap.server.getMailbox("Sent").messages).toHaveLength(0)
  })
})

describe("N10. a draft settled from Sent", () => {
  test("loses its attachments", async () => {
    harness = await startHarness({ imap: { inbox: inbox(1) } })
    const h = harness
    const accountId = await h.connectAccount(h.alice, { sentCopy: "provider" })
    await eventually(
      async () =>
        (await h.host.sql`select 1 from component_mail.folders where role = 'sent'`).length === 1,
    )
    const draftId = await queueDraft(h, accountId, "Filed")
    await h.host
      .sql`insert into component_mail.draft_attachments (id, draft_id, filename, mime_type, size, content)
                     values (${crypto.randomUUID()}, ${draftId}, 'a.txt', 'text/plain', 1, ${Buffer.from("a")})`
    const [{ message_id: messageId }] = (await h.host.sql`
      update component_mail.drafts set state = 'sending', send_at = now() - interval '1 minute',
                             lease_until = now() - interval '1 second', attempts = 1,
                             smtp_started_at = now() - interval '1 minute'
       where id = ${draftId} returning message_id`) as [{ message_id: string }]
    h.imap.deliver("Sent", raw({ id: messageId, subject: "Filed", from: USER }), ["\\Seen"])
    await eventually(async () => {
      await h.host.runJobs({ ignoreDelay: true })
      return (await draftState(h, draftId)).state === "sent"
    })
    expect(h.servers.smtp.received).toHaveLength(0)
    expect(await h.host.sql`select 1 from component_mail.draft_attachments`).toHaveLength(0)
  })
})

describe("N11. the message document", () => {
  test("can be framed by the app only", async () => {
    harness = await startHarness({ imap: { inbox: inbox(1) } })
    const h = harness
    await h.connectAccount()
    await eventually(async () => (await subjects(h)).length === 1)
    const [message] = (await h.host.sql`select id from component_mail.messages`) as Array<{
      id: string
    }>
    const answer = await h.host.call(h.alice, "GET", `/messages/${message!.id}/document`)
    expect(answer.status).toBe(200)
    expect(answer.headers.get("content-security-policy")).toContain("frame-ancestors 'self'")
  })
})

describe("a pending action on a folder deleted elsewhere", () => {
  test("does not stop the account's sync", async () => {
    harness = await startHarness({ imap: { inbox: inbox(1) } })
    const h = harness
    await h.connectAccount()
    await eventually(async () => (await subjects(h)).length === 1)
    const [message] = (await h.host.sql`select id from component_mail.messages`) as Array<{
      id: string
    }>
    await h.json(
      h.host.call(h.alice, "POST", "/messages/actions", {
        body: { messageIds: [message!.id], action: "archive" },
      }),
    )
    await eventually(async () => (await subjects(h, "Archive")).length === 1)
    await eventually(
      async () => (await h.host.sql`select 1 from component_mail.pending_actions`).length === 0,
    )
    await h.deactivate()
    const other = await h.otherClient()
    await other.mailboxDelete("Archive")
    await other.logout()
    // Starred while the folder was already gone; the action waits for the next connection.
    await applyLocally(h.host.db, h.alice.id, [message!.id], "star", undefined)
    const client = await h.otherClient()
    try {
      await flushActions(deps(h), client, await firstAccount(h))
    } finally {
      await client.logout()
    }
    expect(await h.host.sql`select 1 from component_mail.pending_actions`).toHaveLength(0)
  })
})
