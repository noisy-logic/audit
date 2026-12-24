/**
 * Mail inside the real server: the package is built as the builder builds it, installed by the
 * owner through the admin API and used by a member over HTTP, against the local IMAP and SMTP
 * servers. The host is the real one: secrets, jobs (pg-boss), notifications, search and route
 * limits all apply.
 *
 * The one seam: the real `resolvePublic` refuses the loopback test servers, so the test builds
 * its own entry that passes `createMailServer` a `net` (a fixed DNS table under the same private
 * address rule), a `dial` to the loopback ports and the test certificate. The package's own entry,
 * `src/server.ts`, passes none of them, so no built package can switch them on.
 */
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test"
import { buildComponent } from "@audit/component-sdk/build"
import { client, eventually, freePort, signIn } from "@audit/server/test/component-helpers.ts"
import { type RunningServer, startServer } from "@audit/server/src/main.ts"
import { makeTestDatabase, type TestDatabase } from "@audit/testkit/database"
import { addPerson, PASSWORD, type Person, setupWorkspace } from "@audit/testkit/fixtures"
import { cp, mkdir, mkdtemp, rm, symlink } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  CERT,
  type ImapServer,
  MAIL_ADDRESS,
  PASSWORD as MAIL_PASSWORD,
  raw,
  type SmtpServerHandle,
  startImap,
  startSmtp,
  USER,
} from "./support/servers.ts"

// A real server, a package build and pg-boss polling: slower than the other tests.
setDefaultTimeout(120_000)

const MAIL_DIR = join(import.meta.dir, "..")

let db: TestDatabase
let running: RunningServer
let api: ReturnType<typeof client>
let owner: Person
let member: Person
let ownerCookie: string
let memberCookie: string
let imap: ImapServer
let smtp: SmtpServerHandle
let work: string

/** Mail with the test seams, built from a folder holding the real manifest and migrations. */
const buildMail = async (outDir: string, ports: Record<number, number>): Promise<string> => {
  const dir = join(work, "mail")
  await mkdir(join(dir, "src"), { recursive: true })
  await cp(join(MAIL_DIR, "audit-component.json"), join(dir, "audit-component.json"))
  await cp(join(MAIL_DIR, "migrations"), join(dir, "migrations"), { recursive: true })
  // The pages as they are; only the server entry is replaced.
  await cp(join(MAIL_DIR, "src/web.tsx"), join(dir, "src/web.tsx"))
  await cp(join(MAIL_DIR, "src/web"), join(dir, "src/web"), { recursive: true })
  await cp(join(MAIL_DIR, "src/style.css"), join(dir, "src/style.css"))
  await symlink(join(MAIL_DIR, "node_modules"), join(dir, "node_modules"))
  const dns = { "imap.mail.test": [MAIL_ADDRESS], "smtp.mail.test": [MAIL_ADDRESS] }
  await Bun.write(
    join(dir, "src/server.ts"),
    `import { createMailServer } from ${JSON.stringify(join(MAIL_DIR, "src/mail.ts"))}
import { isPublicAddress } from ${JSON.stringify(require.resolve("@audit/infrastructure/address"))}
const dns = ${JSON.stringify(dns)}
const ports = ${JSON.stringify(ports)}
export default createMailServer({
  ca: [${JSON.stringify(CERT)}],
  timings: { undoMs: 1500, idleDebounceMs: 50 },
  net: {
    resolvePublic: async (name) => {
      const addresses = dns[name.toLowerCase()]
      if (addresses === undefined) throw Object.assign(new Error(name + " does not resolve"), { code: "unresolved" })
      if (!addresses.every(isPublicAddress)) throw Object.assign(new Error(name + " is private"), { code: "not_public" })
      return addresses
    },
  },
  dial: (address, port) =>
    address === ${JSON.stringify(MAIL_ADDRESS)} && ports[port] !== undefined
      ? { host: "127.0.0.1", port: ports[port] }
      : { host: address, port },
})
`,
  )
  const built = await buildComponent({ dir, outDir })
  return built.file.slice(built.file.lastIndexOf("/") + 1)
}

beforeAll(async () => {
  work = await mkdtemp(join(tmpdir(), "audit-mail-server-"))
  imap = await startImap({
    inbox: [{ raw: raw({ id: "hello@example.org", subject: "Hello pineapple", text: "First" }) }],
  })
  smtp = await startSmtp(true)
  db = await makeTestDatabase()
  await mkdir(db.config.componentsDir, { recursive: true })
  const file = await buildMail(db.config.componentsDir, { 993: imap.port, 465: smtp.port })
  const port = freePort()
  const origin = `http://localhost:${port}`
  api = client(origin)
  running = await startServer({ ...db.config, port, url: new URL(origin) }, { gracefulStopMs: 500 })
  owner = await setupWorkspace(db)
  member = await addPerson(db, owner, "Mia", "member")
  ownerCookie = await signIn(origin, owner.email)
  memberCookie = await signIn(origin, member.email)
  const installed = await api.post("/api/admin/components/install", ownerCookie, {
    file,
    password: PASSWORD,
  })
  expect(installed.status).toBe(200)
}, 180_000)

afterAll(async () => {
  await running?.stop()
  await db?.drop()
  await imap?.close()
  await smtp?.close()
  if (work !== undefined) await rm(work, { recursive: true, force: true })
})

const json = async <A>(response: Response): Promise<A> => {
  const text = await response.text()
  if (response.status >= 400) throw new Error(`HTTP ${response.status}: ${text}`)
  return (text === "" ? {} : JSON.parse(text)) as A
}

const mail = (path: string) => `/api/components/mail${path}`

/** The state of the member's draft. */
const stateOf = async (id: string) =>
  (await json<{ draft: { state: string } }>(await api.get(mail(`/drafts/${id}`), memberCookie)))
    .draft.state

describe("Mail in the real server", () => {
  let accountId: string
  let inboxId: string
  let messageId: string

  test("a member connects an account; its first sync arrives", async () => {
    const created = await json<{ account: { id: string; state: string } }>(
      await api.post(mail("/accounts"), memberCookie, {
        email: USER,
        password: MAIL_PASSWORD,
        imap: { host: "imap.mail.test", port: 993 },
        smtp: { host: "smtp.mail.test", port: 465 },
      }),
    )
    accountId = created.account.id
    expect(created.account.state).toBe("ok")
    const folders = await eventually(async () => {
      const answer = await json<{
        folders: Array<{ id: string; role: string | null; total: number }>
      }>(await api.get(mail(`/accounts/${accountId}/folders`), memberCookie))
      const inbox = answer.folders.find((folder) => folder.role === "inbox")
      return inbox !== undefined && inbox.total === 1 ? answer.folders : undefined
    })
    inboxId = folders.find((folder) => folder.role === "inbox")!.id
    // The password is sealed in the host's secrets, never in Mail's tables.
    const leaked = await db.superuser.unsafe(
      `select 1 from component_mail.accounts where row_to_json(accounts)::text like '%' || $1 || '%'`,
      [MAIL_PASSWORD],
    )
    expect(leaked).toHaveLength(0)
  })

  test("the member reads the thread and the message", async () => {
    const threads = await json<{ threads: Array<{ subject: string; latest: { id: string } }> }>(
      await api.get(mail(`/folders/${inboxId}/threads`), memberCookie),
    )
    expect(threads.threads.map((thread) => thread.subject)).toEqual(["Hello pineapple"])
    messageId = threads.threads[0]!.latest.id
    const { message } = await json<{ message: { text: string; document: string } }>(
      await api.get(mail(`/messages/${messageId}`), memberCookie),
    )
    expect(message.text).toContain("First")
    const page = await api.get(mail(`/messages/${messageId}/document`), memberCookie)
    expect(page.headers.get("content-security-policy")).toEndWith(
      "; sandbox allow-popups allow-popups-to-escape-sandbox",
    )
  })

  test("another member, even the owner, cannot read it", async () => {
    expect((await api.get(mail(`/messages/${messageId}`), ownerCookie)).status).toBe(404)
  })

  test("an action reaches the server", async () => {
    await json(
      await api.post(mail("/messages/actions"), memberCookie, {
        messageIds: [messageId],
        action: "star",
      }),
    )
    await eventually(async () =>
      (imap.server.getMailbox("INBOX").messages[0]?.flags ?? []).includes("\\Flagged")
        ? true
        : undefined,
    )
  })

  const draft = async (subject: string) =>
    (
      await json<{ draft: { id: string } }>(
        await api.post(mail("/drafts"), memberCookie, {
          accountId,
          to: [{ address: "bob@example.org" }],
          subject,
          text: "Hi",
        }),
      )
    ).draft.id

  test("a message is undone within the window, then sent once", async () => {
    const id = await draft("Undone first")
    expect((await api.post(mail(`/drafts/${id}/send`), memberCookie)).status).toBe(202)
    const undone = await api.post(mail(`/drafts/${id}/undo`), memberCookie)
    expect(undone.status).toBe(200)
    expect(await stateOf(id)).toBe("draft")
    expect((await api.post(mail(`/drafts/${id}/send`), memberCookie)).status).toBe(202)
    await eventually(async () => ((await stateOf(id)) === "sent" ? true : undefined), 60_000)
    expect(smtp.received.filter((message) => message.raw.includes("Undone first"))).toHaveLength(1)
  })

  test("a message sent without undo goes out and is filed in Sent", async () => {
    const id = await draft("Straight out")
    await api.post(mail(`/drafts/${id}/send`), memberCookie)
    await eventually(async () => ((await stateOf(id)) === "sent" ? true : undefined), 60_000)
    expect(smtp.received.filter((message) => message.raw.includes("Straight out"))).toHaveLength(1)
    await eventually(async () =>
      imap.server
        .getMailbox("Sent")
        .messages.some((message) => message.raw.includes("Straight out"))
        ? true
        : undefined,
    )
  })

  test("new inbox mail notifies the member", async () => {
    imap.deliver(
      "INBOX",
      raw({ id: "news@example.org", subject: "Fresh news", from: "Carol <c@example.org>" }),
    )
    const notification = await eventually(async () => {
      const inbox = await json<Array<{ kind: string; payload: Record<string, unknown> }>>(
        await api.get("/api/notifications", memberCookie),
      )
      return inbox.find((item) => item.kind === "component")
    }, 30_000)
    expect(notification.payload).toMatchObject({
      componentId: "mail",
      title: "Carol",
      body: "Fresh news",
    })
  })

  test("the app's search finds the member's mail and only theirs", async () => {
    const groups = await json<Array<{ componentId: string; hits: Array<{ title: string }> }>>(
      await api.get("/api/search/components?q=pineapple", memberCookie),
    )
    expect(
      groups.find((group) => group.componentId === "mail")?.hits.map((hit) => hit.title),
    ).toEqual(["Hello pineapple"])
    const others = await json<Array<{ componentId: string; hits: Array<unknown> }>>(
      await api.get("/api/search/components?q=pineapple", ownerCookie),
    )
    expect(others.find((group) => group.componentId === "mail")?.hits ?? []).toEqual([])
  })

  test("removing the account removes its mail and its secret", async () => {
    expect((await api.delete(mail(`/accounts/${accountId}`), memberCookie)).status).toBe(204)
    expect(await db.superuser.unsafe(`select 1 from component_mail.messages`)).toHaveLength(0)
    const secrets = await db.superuser.unsafe(
      `select name from component_secrets where name like 'account:%'`,
    )
    expect(secrets).toHaveLength(0)
  })
})
