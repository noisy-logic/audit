import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test"
import { eventually, raw, USER } from "./support/servers.ts"
import { type Harness, startHarness } from "./support/setup.ts"

// Real IMAP and SMTP servers and an undo window measured in real time.
setDefaultTimeout(30_000)

let harness: Harness | null = null

afterEach(async () => {
  await harness?.close()
  harness = null
})

interface DraftAnswer {
  readonly draft: {
    readonly id: string
    readonly state: string
    readonly to: ReadonlyArray<{ name?: string; address: string }>
    readonly cc: ReadonlyArray<{ name?: string; address: string }>
    readonly subject: string
    readonly text: string
    readonly sendAt: string | null
    readonly attachments: ReadonlyArray<{ filename: string; size: number }>
  }
}

const original = raw({
  id: "orig@example.org",
  subject: "Hello",
  from: "Bob <bob@example.org>",
  to: `Alice <${USER}>, Carol <carol@example.org>`,
  references: ["root@example.org"],
  inReplyTo: "root@example.org",
  text: "Shall we meet on Friday?",
})

const ready = async (h: Harness): Promise<string> => {
  await h.connectAccount()
  await eventually(
    async () => (await h.host.sql`select 1 from component_mail.messages`).length === 1,
  )
  const [{ id }] = (await h.host.sql`select id from component_mail.messages`) as [{ id: string }]
  return id
}

const state = async (h: Harness, draftId: string): Promise<string> => {
  const [row] = (await h.host
    .sql`select state from component_mail.drafts where id = ${draftId}`) as Array<{
    state: string
  }>
  return row?.state ?? "missing"
}

/** Runs due jobs until the draft leaves the outbox (sent or failed). */
const drain = async (h: Harness, draftId: string) => {
  await eventually(async () => {
    await h.host.runJobs()
    return ["sent", "failed"].includes(await state(h, draftId))
  })
}

const header = (message: string, name: string): string | undefined =>
  new RegExp(`^${name}: (.*(?:\\r\\n[ \\t].*)*)`, "mi")
    .exec(message)?.[1]
    ?.replace(/\r\n[ \t]+/g, " ")

describe("sending", () => {
  test("a reply carries threading headers, waits out the undo window, goes once and is filed in Sent", async () => {
    harness = await startHarness({ imap: { inbox: [{ raw: original }] } })
    const h = harness
    const sourceId = await ready(h)
    const created = await h.json<DraftAnswer>(
      h.host.call(h.alice, "POST", "/drafts", {
        body: { reply: { messageId: sourceId, mode: "reply" } },
      }),
    )
    expect(created.draft.to).toEqual([{ name: "Bob", address: "bob@example.org" }])
    expect(created.draft.cc).toEqual([])
    expect(created.draft.subject).toBe("Re: Hello")
    expect(created.draft.text).toContain("> Shall we meet on Friday?")
    await h.json(
      h.host.call(h.alice, "PATCH", `/drafts/${created.draft.id}`, {
        body: { text: "Friday works.", bcc: [{ address: "secret@example.org" }] },
      }),
    )
    const queued = await h.host.call(h.alice, "POST", `/drafts/${created.draft.id}/send`)
    expect(queued.status).toBe(202)
    expect(((await queued.json()) as DraftAnswer).draft.state).toBe("queued")

    // Not yet: the undo window is still open.
    await h.host.runJobs({ ignoreDelay: true })
    expect(h.servers.smtp.received).toHaveLength(0)

    await drain(h, created.draft.id)
    expect(await state(h, created.draft.id)).toBe("sent")
    expect(h.servers.smtp.received).toHaveLength(1)
    const [sent] = h.servers.smtp.received
    expect(sent!.to.toSorted()).toEqual(["bob@example.org", "secret@example.org"])
    expect(header(sent!.raw, "In-Reply-To")).toBe("<orig@example.org>")
    expect(header(sent!.raw, "References")).toBe("<root@example.org> <orig@example.org>")
    expect(header(sent!.raw, "Subject")).toBe("Re: Hello")
    expect(header(sent!.raw, "Bcc")).toBeUndefined()
    const messageId = header(sent!.raw, "Message-ID")
    expect(messageId).toMatch(/^<[0-9a-f-]{36}@mail\.test>$/)

    await eventually(() => h.imap.server.getMailbox("Sent").messages.length === 1)
    const filed = h.imap.server.getMailbox("Sent").messages[0]!
    expect(header(filed.raw, "Message-ID")).toBe(messageId)
    expect(header(filed.raw, "Bcc")).toBe("secret@example.org")
    expect(filed.flags).toContain("\\Seen")
    await eventually(() =>
      (h.imap.server.getMailbox("INBOX").messages[0]?.flags ?? []).includes("\\Answered"),
    )
    expect(h.host.published.some((event) => event.topic === "mail.drafts")).toBe(true)
  })

  test("reply all answers everyone but the account itself; forward copies the files", async () => {
    const withFile = [
      "From: Bob <bob@example.org>",
      `To: ${USER}, Carol <carol@example.org>`,
      "Cc: Dave <dave@example.org>",
      "Subject: Report",
      "Message-ID: <report@example.org>",
      "MIME-Version: 1.0",
      'Content-Type: multipart/mixed; boundary="m"',
      "",
      "--m",
      "Content-Type: text/plain; charset=utf-8",
      "",
      "See attached.",
      "--m",
      "Content-Type: application/pdf",
      'Content-Disposition: attachment; filename="report.pdf"',
      "Content-Transfer-Encoding: base64",
      "",
      Buffer.from("%PDF-1.4 test").toString("base64"),
      "--m--",
    ].join("\r\n")
    harness = await startHarness({ imap: { inbox: [{ raw: withFile }] } })
    const h = harness
    const sourceId = await ready(h)
    const all = await h.json<DraftAnswer>(
      h.host.call(h.alice, "POST", "/drafts", {
        body: { reply: { messageId: sourceId, mode: "reply_all" } },
      }),
    )
    expect(all.draft.to.map((entry) => entry.address)).toEqual(["bob@example.org"])
    expect(all.draft.cc.map((entry) => entry.address)).toEqual([
      "carol@example.org",
      "dave@example.org",
    ])
    const forward = await h.json<DraftAnswer>(
      h.host.call(h.alice, "POST", "/drafts", {
        body: { reply: { messageId: sourceId, mode: "forward" } },
      }),
    )
    expect(forward.draft.subject).toBe("Fwd: Report")
    expect(forward.draft.to).toEqual([])
    expect(forward.draft.attachments).toEqual([
      expect.objectContaining({ filename: "report.pdf", size: "%PDF-1.4 test".length }),
    ])
    await h.json(
      h.host.call(h.alice, "PATCH", `/drafts/${forward.draft.id}`, {
        body: { to: [{ address: "erin@example.org" }] },
      }),
    )
    await h.json(h.host.call(h.alice, "POST", `/drafts/${forward.draft.id}/send`))
    await drain(h, forward.draft.id)
    const [sent] = h.servers.smtp.received
    expect(sent!.raw).toMatch(/Content-Disposition: attachment; filename="?report\.pdf"?/)
    expect(header(sent!.raw, "In-Reply-To")).toBeUndefined()
  })

  test("can be undone within the window, and not after it", async () => {
    harness = await startHarness({ imap: { inbox: [{ raw: original }] } })
    const h = harness
    await ready(h)
    const [{ id: accountId }] = (await h.host.sql`select id from component_mail.accounts`) as [
      {
        id: string
      },
    ]
    const created = await h.json<DraftAnswer>(
      h.host.call(h.alice, "POST", "/drafts", {
        body: {
          accountId,
          to: [{ address: "bob@example.org" }],
          subject: "Oops",
          text: "Wrong person",
        },
      }),
    )
    await h.json(h.host.call(h.alice, "POST", `/drafts/${created.draft.id}/send`))
    const undone = await h.json<DraftAnswer>(
      h.host.call(h.alice, "POST", `/drafts/${created.draft.id}/undo`),
    )
    expect(undone.draft.state).toBe("draft")
    expect(undone.draft.sendAt).toBeNull()
    await h.host.runJobs({ ignoreDelay: true })
    await h.host.runJobs({ ignoreDelay: true })
    expect(h.servers.smtp.received).toHaveLength(0)
    expect(await state(h, created.draft.id)).toBe("draft")

    await h.json(h.host.call(h.alice, "POST", `/drafts/${created.draft.id}/send`))
    await drain(h, created.draft.id)
    const late = await h.host.call(h.alice, "POST", `/drafts/${created.draft.id}/undo`)
    expect(late.status).toBe(409)
    expect(h.servers.smtp.received).toHaveLength(1)
  })

  test("refuses a message without recipients", async () => {
    harness = await startHarness()
    const h = harness
    const accountId = await h.connectAccount()
    const created = await h.json<DraftAnswer>(
      h.host.call(h.alice, "POST", "/drafts", { body: { accountId } }),
    )
    const answer = await h.host.call(h.alice, "POST", `/drafts/${created.draft.id}/send`)
    expect(answer.status).toBe(400)
  })
})

/** Queues a new message from the harness's account and returns its draft id. */
const queueOne = async (h: Harness): Promise<string> => {
  const [{ id: accountId }] = (await h.host.sql`select id from component_mail.accounts`) as [
    {
      id: string
    },
  ]
  const created = await h.json<DraftAnswer>(
    h.host.call(h.alice, "POST", "/drafts", {
      body: {
        accountId,
        to: [{ address: "bob@example.org" }],
        subject: "Once",
        text: "Only once",
      },
    }),
  )
  await h.json(h.host.call(h.alice, "POST", `/drafts/${created.draft.id}/send`))
  return created.draft.id
}

describe("sending under retries", () => {
  test("a temporary SMTP failure is retried and the message goes once", async () => {
    harness = await startHarness({ imap: { inbox: [{ raw: original }] } })
    const h = harness
    await ready(h)
    h.servers.smtp.failNext = 1
    const draftId = await queueOne(h)
    await drain(h, draftId)
    expect(h.servers.smtp.received).toHaveLength(1)
    const [row] = (await h.host
      .sql`select attempts from component_mail.drafts where id = ${draftId}`) as Array<{
      attempts: number
    }>
    expect(row!.attempts).toBe(2)
  })

  test("a failure after SMTP accepted the message never sends it again", async () => {
    harness = await startHarness({ imap: { inbox: [{ raw: original }] } })
    const h = harness
    await ready(h)
    await eventually(
      async () =>
        (await h.host.sql`select 1 from component_mail.folders where role = 'sent'`).length === 1,
    )
    h.imap.server.deleteMailbox("Sent")
    const draftId = await queueOne(h)
    await drain(h, draftId)
    expect(await state(h, draftId)).toBe("sent")
    // Filing in Sent failed outside the send; the message is sent all the same.
    await eventually(() =>
      h.host.logs.some((entry) => entry.message.includes("could not be filed")),
    )
    h.imap.server.createMailbox("Sent")
    // The scheduled sync files what is missing, once, and never sends again.
    for (let pass = 0; pass < 2; pass++) {
      await h.host.jobs.enqueue("sync", null)
      await h.host.runJobs()
      await eventually(() => h.imap.server.getMailbox("Sent").messages.length === 1)
    }
    await eventually(async () => {
      const [row] = (await h.host
        .sql`select sent_copy_done from component_mail.drafts where id = ${draftId}`) as Array<{
        sent_copy_done: boolean
      }>
      return row!.sent_copy_done
    })
    expect(h.servers.smtp.received).toHaveLength(1)
    expect(h.imap.server.getMailbox("Sent").messages).toHaveLength(1)
  })

  test("duplicate deliveries of the job send once", async () => {
    harness = await startHarness({ imap: { inbox: [{ raw: original }] } })
    const h = harness
    await ready(h)
    const draftId = await queueOne(h)
    const job = h.host.jobQueue[0]!
    h.host.jobQueue.push({ ...job }, { ...job })
    await Bun.sleep(400)
    await h.host.runJobs({ concurrent: true })
    await drain(h, draftId)
    await h.host.runJobs({ ignoreDelay: true })
    expect(h.servers.smtp.received).toHaveLength(1)
  })

  test("a run that died mid-send is recovered from Sent without sending again", async () => {
    harness = await startHarness({ imap: { inbox: [{ raw: original }] } })
    const h = harness
    await ready(h)
    await eventually(
      async () =>
        (await h.host.sql`select 1 from component_mail.folders where role = 'sent'`).length === 1,
    )
    const draftId = await queueOne(h)
    const [{ message_id: messageId }] = (await h.host.sql`
      update component_mail.drafts set state = 'sending', send_at = now() - interval '1 minute',
                             lease_until = now() - interval '1 second', attempts = 1,
                             smtp_started_at = now() - interval '1 minute'
       where id = ${draftId} returning message_id`) as [{ message_id: string }]
    // The provider filed the message before the process died.
    h.imap.deliver(
      "Sent",
      raw({ id: messageId, subject: "Once", from: USER, to: "bob@example.org" }),
      ["\\Seen"],
    )
    await drain(h, draftId)
    expect(await state(h, draftId)).toBe("sent")
    expect(h.servers.smtp.received).toHaveLength(0)
    expect(h.imap.server.getMailbox("Sent").messages).toHaveLength(1)
  })
})
