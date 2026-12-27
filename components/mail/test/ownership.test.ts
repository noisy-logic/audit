import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test"
import type { ComponentMethod } from "@audit/component-sdk/server"
import { member } from "./support/host.ts"
import { withParts } from "./support/fixtures.ts"
import { eventually } from "./support/servers.ts"
import { type Harness, startHarness } from "./support/setup.ts"

// One real IMAP account shared by every check in this file.
setDefaultTimeout(30_000)

let h: Harness
const ids = {
  account: "",
  folder: "",
  thread: "",
  message: "",
  attachment: "",
  draft: "",
  draftAttachment: "",
}

beforeAll(async () => {
  h = await startHarness({ imap: { inbox: [{ raw: withParts() }] } })
  ids.account = await h.connectAccount()
  await eventually(
    async () => (await h.host.sql`select 1 from component_mail.attachments`).length === 2,
  )
  const [message] = (await h.host
    .sql`select id, folder_id, thread_id from component_mail.messages`) as Array<{
    id: string
    folder_id: string
    thread_id: string
  }>
  ids.message = message!.id
  ids.folder = message!.folder_id
  ids.thread = message!.thread_id
  const [attachment] = (await h.host
    .sql`select id from component_mail.attachments where not inline`) as Array<{ id: string }>
  ids.attachment = attachment!.id
  const draft = await h.json<{ draft: { id: string } }>(
    h.host.call(h.alice, "POST", "/drafts", {
      body: { reply: { messageId: ids.message, mode: "reply" } },
    }),
  )
  ids.draft = draft.draft.id
  const file = await h.json<{ attachment: { id: string } }>(
    h.host.call(h.alice, "POST", `/drafts/${ids.draft}/attachments?filename=notes.txt`, {
      raw: new TextEncoder().encode("private notes"),
      headers: { "content-type": "text/plain" },
    }),
  )
  ids.draftAttachment = file.attachment.id
})

afterAll(async () => {
  await h.close()
})

/** Every route that names an account, folder, thread, message, attachment or draft by id. */
const attempts = (): ReadonlyArray<readonly [ComponentMethod, string, unknown?]> => [
  ["PATCH", `/accounts/${ids.account}`, { displayName: "Mine now" }],
  ["DELETE", `/accounts/${ids.account}`],
  ["POST", `/accounts/${ids.account}/sync`],
  ["GET", `/accounts/${ids.account}/folders`],
  ["POST", `/folders/${ids.folder}/older`, {}],
  ["GET", `/folders/${ids.folder}/threads`],
  ["GET", `/folders/${ids.folder}/messages`],
  ["GET", `/threads/${ids.thread}`],
  ["GET", `/messages/${ids.message}`],
  ["GET", `/messages/${ids.message}?images=allow`],
  ["GET", `/messages/${ids.message}/document`],
  ["GET", `/messages/${ids.message}/attachments/${ids.attachment}`],
  ["POST", "/messages/actions", { messageIds: [ids.message], action: "read" }],
  ["POST", "/messages/actions", { messageIds: [ids.message], action: "delete" }],
  [
    "POST",
    "/messages/actions",
    { messageIds: [ids.message], action: "move", folderId: ids.folder },
  ],
  ["GET", `/search?q=pineapple&accountId=${ids.account}`],
  ["GET", `/drafts?accountId=${ids.account}`],
  ["GET", `/drafts/${ids.draft}`],
  ["PATCH", `/drafts/${ids.draft}`, { text: "Hijacked" }],
  ["DELETE", `/drafts/${ids.draft}`],
  ["POST", `/drafts/${ids.draft}/send`],
  ["POST", `/drafts/${ids.draft}/undo`],
  ["DELETE", `/drafts/${ids.draft}/attachments/${ids.draftAttachment}`],
  ["POST", "/drafts", { reply: { messageId: ids.message, mode: "forward" } }],
  ["POST", "/drafts", { accountId: ids.account, to: [{ address: "x@example.org" }] }],
]

describe("another person, even the workspace owner,", () => {
  const owner = member("olivia", "owner")
  const admin = member("adam", "admin")

  for (const [label, user] of [
    ["the owner", owner],
    ["an admin", admin],
  ] as const) {
    test(`cannot read or act on an account, message, attachment or draft by id (${label})`, async () => {
      h.host.people.add(user)
      for (const [method, path, body] of attempts()) {
        const answer = await h.host.call(user, method, path, body === undefined ? {} : { body })
        expect({ method, path, status: answer.status }).toEqual({ method, path, status: 404 })
      }
      const upload = await h.host.call(
        user,
        "POST",
        `/drafts/${ids.draft}/attachments?filename=x.txt`,
        {
          raw: new TextEncoder().encode("x"),
        },
      )
      expect(upload.status).toBe(404)
    })

    test(`sees none of it in lists and search (${label})`, async () => {
      expect(await h.json(h.host.call(user, "GET", "/accounts"))).toMatchObject({ accounts: [] })
      expect(await h.json(h.host.call(user, "GET", "/drafts"))).toEqual({ drafts: [] })
      expect(await h.json(h.host.call(user, "GET", "/search?q=pineapple"))).toEqual({
        messages: [],
        nextCursor: null,
      })
      expect(
        await h.host.searchProvider()({ userId: user.id, text: "pineapple", limit: 10 }),
      ).toEqual([])
    })
  }

  test("left everything as it was", async () => {
    const [message] = (await h.host
      .sql`select seen, folder_id from component_mail.messages where id = ${ids.message}`) as Array<{
      seen: boolean
      folder_id: string
    }>
    expect(message).toEqual({ seen: false, folder_id: ids.folder })
    const [draft] = (await h.host
      .sql`select state, body_text from component_mail.drafts where id = ${ids.draft}`) as Array<{
      state: string
      body_text: string
    }>
    expect(draft!.state).toBe("draft")
    expect(draft!.body_text).not.toContain("Hijacked")
    expect(await h.host.sql`select 1 from component_mail.draft_attachments`).toHaveLength(1)
    expect(await h.host.sql`select 1 from component_mail.accounts`).toHaveLength(1)
    // The account owner still reaches all of it.
    expect((await h.host.call(h.alice, "GET", `/messages/${ids.message}`)).status).toBe(200)
    expect((await h.host.call(h.alice, "GET", `/drafts/${ids.draft}`)).status).toBe(200)
  })

  test("cannot move their own messages into someone else's folder", async () => {
    // Bob connects the same mailbox as his own account; Alice's folder id stays hers.
    const bobAccount = await h.connectAccount(h.bob)
    await eventually(
      async () =>
        (await h.host.sql`select 1 from component_mail.messages where account_id = ${bobAccount}`)
          .length === 1,
    )
    const [own] = (await h.host
      .sql`select id from component_mail.messages where account_id = ${bobAccount}`) as Array<{
      id: string
    }>
    const answer = await h.host.call(h.bob, "POST", "/messages/actions", {
      body: { messageIds: [own!.id], action: "move", folderId: ids.folder },
    })
    expect(answer.status).toBe(404)
    const mixed = await h.host.call(h.bob, "POST", "/messages/actions", {
      body: { messageIds: [own!.id, ids.message], action: "read" },
    })
    expect(mixed.status).toBe(404)
    const [mine] = (await h.host
      .sql`select seen from component_mail.messages where id = ${own!.id}`) as Array<{
      seen: boolean
    }>
    expect(mine!.seen).toBe(false)
  })

  test("ids that are not ids read as missing", async () => {
    for (const path of [
      "/messages/not-an-id",
      "/drafts/1",
      `/folders/${"0".repeat(36)}/threads`,
      "/threads/%00",
    ]) {
      expect((await h.host.call(h.alice, "GET", path)).status).toBe(404)
    }
  })
})
