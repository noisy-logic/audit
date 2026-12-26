import "../../../../apps/web/test/dom.ts"
import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { act, cleanup, fireEvent, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import {
  type FakeHost,
  fullMessage,
  INBOX,
  installHost,
  json,
  mailbox,
  refusal,
  renderPage,
  summary,
} from "./harness.tsx"

// Kit parts use Lingui macros: loaded after dom.ts registers their stand-in.
const { MailApp } = await import("../../src/web/mail-app.tsx")

let fake: FakeHost

beforeEach(() => {
  fake = installHost()
  localStorage.clear()
})
afterEach(cleanup)

/** Queries over the whole document: dialogs and menus render outside the page. */
const page = () => within(document.body)

const rowButton = (subject: string) =>
  page()
    .getAllByRole("button")
    .find((element) => element.textContent?.includes(subject))!

describe("the mail page", () => {
  test("sends a first visit to the accounts page", async () => {
    fake.on("GET", "/accounts", () => json({ accounts: [], limits: {} }))
    renderPage(<MailApp />)
    await waitFor(() => expect(fake.navigations).toEqual(["/accounts"]))
    // With no account there are no folders to ask for.
    expect(fake.calls.map((call) => call.path)).not.toContain("/accounts//folders")
  })

  test("lists the inbox with unread, attachments and snippets, and opens a conversation", async () => {
    const first = summary(1, { hasAttachments: true })
    mailbox(fake, [first, summary(2)])
    fake.on("POST", "/messages/actions", () => json({ applied: 1 }))
    renderPage(<MailApp />)
    const list = await page().findByRole("list", { name: "Inbox" })
    const rows = within(list).getAllByRole("listitem")
    expect(rows).toHaveLength(2)
    expect(rows[0]!.getAttribute("aria-posinset")).toBe("1")
    expect(rows[0]!.textContent).toContain("Unread")
    expect(rows[0]!.textContent).toContain("Has attachments")
    expect(rows[0]!.textContent).toContain("Snippet 1")
    await userEvent.click(rowButton("Subject 1"))
    expect(await page().findByRole("heading", { name: "Subject 1" })).toBeDefined()
    // Opening an unread message marks it read, quietly.
    await waitFor(() =>
      expect(fake.callsTo("POST", "/messages/actions")[0]?.body).toEqual({
        messageIds: [first.id],
        action: "read",
      }),
    )
    expect(fake.toasts).toEqual([])
  })

  test("shows hostile mail only through the sandboxed document route", async () => {
    const hostile = summary(1, {
      subject: '<img src=x onerror="alert(1)">',
      snippet: "<script>alert(1)</script>",
      from: { name: '"><svg onload=alert(1)>', address: "evil@example.org" },
    })
    mailbox(fake, [hostile])
    fake.on("GET", `/messages/${hostile.id}`, () =>
      json({
        message: fullMessage(hostile, {
          document: '<script>parent.alert(1)</script><a href="javascript:alert(1)">x</a>',
        }),
      }),
    )
    fake.on("POST", "/messages/actions", () => json({ applied: 1 }))
    renderPage(<MailApp />)
    await userEvent.click(await page().findByRole("button", { name: /Sender|svg/ }))
    const frame = await page().findByTitle("Message text")
    expect(frame.getAttribute("src")).toBe(`/api/components/mail/messages/${hostile.id}/document`)
    expect(frame.hasAttribute("srcdoc")).toBe(false)
    const sandbox = frame.getAttribute("sandbox")!.split(" ")
    expect(sandbox).not.toContain("allow-scripts")
    expect(sandbox).not.toContain("allow-forms")
    expect(sandbox).not.toContain("allow-top-navigation")
    // The page shows names and subjects as text, never as markup.
    expect(document.querySelector("script, svg[onload], img[onerror]")).toBeNull()
    expect(page().getAllByText('<img src=x onerror="alert(1)">').length).toBeGreaterThan(0)
  })

  test("puts an archived message back and says so when the server refuses", async () => {
    const first = summary(1, { seen: true })
    mailbox(fake, [first, summary(2)])
    fake.on("POST", "/messages/actions", () => refusal(409, "refused", "The folder is read-only."))
    renderPage(<MailApp />)
    const list = await page().findByRole("list", { name: "Inbox" })
    await userEvent.click(within(list).getByRole("checkbox", { name: /Subject 1/ }))
    await userEvent.click(
      within(page().getByRole("toolbar", { name: "Actions on selected messages" })).getByRole(
        "button",
        { name: "Archive" },
      ),
    )
    await waitFor(() =>
      expect(fake.toasts).toEqual([
        {
          kind: "error",
          message: "That did not work, so nothing changed. The folder is read-only.",
        },
      ]),
    )
    expect(within(list).getAllByRole("listitem")).toHaveLength(2)
  })

  test("archives at once and offers an undo that moves it back", async () => {
    const first = summary(1, { seen: true })
    const server = mailbox(fake, [first, summary(2)])
    fake.on("POST", "/messages/actions", () => {
      server.set([summary(2)])
      return json({ applied: 1, markedOnly: 0 })
    })
    renderPage(<MailApp />)
    const list = await page().findByRole("list", { name: "Inbox" })
    await userEvent.click(within(list).getByRole("checkbox", { name: /Subject 1/ }))
    await userEvent.click(
      within(page().getByRole("toolbar", { name: "Actions on selected messages" })).getByRole(
        "button",
        { name: "Archive" },
      ),
    )
    await waitFor(() => expect(within(list).getAllByRole("listitem")).toHaveLength(1))
    const toast = fake.toasts.at(-1)!
    expect(toast.message).toBe("Archived.")
    act(() => toast.action!.run())
    await waitFor(() =>
      expect(fake.callsTo("POST", "/messages/actions").at(-1)?.body).toEqual({
        messageIds: [first.id],
        action: "move",
        folderId: INBOX.id,
      }),
    )
  })

  test("keeps the change undone when the connection drops", async () => {
    mailbox(fake, [summary(1, { seen: true })])
    fake.on("POST", "/messages/actions", () => "drop")
    renderPage(<MailApp />)
    const list = await page().findByRole("list", { name: "Inbox" })
    await userEvent.click(within(list).getByRole("button", { name: "Star" }))
    await waitFor(() =>
      expect(fake.toasts.at(-1)?.message).toBe(
        "The server could not be reached, so nothing changed. Try again.",
      ),
    )
    expect(within(list).getByRole("button", { name: "Star" }).getAttribute("aria-pressed")).toBe(
      "false",
    )
  })

  test("explains a list that cannot load and retries", async () => {
    mailbox(fake, [summary(1)])
    let up = false
    fake.on("GET", `/folders/${INBOX.id}/threads`, () =>
      up ? json({ threads: [], nextCursor: null }) : "drop",
    )
    renderPage(<MailApp />)
    expect(await page().findByText("Messages could not load.")).toBeDefined()
    expect(
      page().getByText("The server could not be reached. Check your connection."),
    ).toBeDefined()
    up = true
    await userEvent.click(page().getByRole("button", { name: "Try again" }))
    expect(await page().findByText("Nothing here")).toBeDefined()
  })

  test("says when the server refused an action it had accepted", async () => {
    mailbox(fake, [summary(1)])
    renderPage(<MailApp />)
    await page().findByRole("list", { name: "Inbox" })
    act(() =>
      fake.emit("mail.folders", {
        accountId: summary(1).accountId,
        folderIds: [INBOX.id],
        refused: { action: "move", messageIds: [summary(1).id, summary(2).id] },
      }),
    )
    expect(fake.toasts.at(-1)).toEqual({
      kind: "error",
      message: "Your mail server refused to move 2 messages. They are back where they were.",
    })
  })

  test("shows new mail without closing the open message", async () => {
    const server = mailbox(fake, [summary(2)])
    fake.on("POST", "/messages/actions", () => json({ applied: 1 }))
    renderPage(<MailApp />)
    await userEvent.click(await page().findByRole("button", { name: /Subject 2/ }))
    await page().findByRole("heading", { name: "Subject 2" })
    const fresh = summary(1)
    server.set([fresh, summary(2)])
    act(() => fake.emit("mail.folders", { accountId: fresh.accountId, folderIds: [INBOX.id] }))
    const list = page().getByRole("list", { name: "Inbox" })
    await waitFor(() => expect(within(list).getAllByRole("listitem")).toHaveLength(2))
    expect(page().getByRole("heading", { name: "Subject 2" })).toBeDefined()
  })

  test("moves with j and k, archives with e, opens help with ?, and ignores keys in the search field", async () => {
    mailbox(fake, [summary(1, { seen: true }), summary(2), summary(3)])
    fake.on("POST", "/messages/actions", () => json({ applied: 1 }))
    renderPage(<MailApp />)
    await page().findByRole("list", { name: "Inbox" })
    const search = page().getByRole("searchbox", { name: "Search mail" })
    await userEvent.type(search, "je?")
    expect(fake.callsTo("POST", "/messages/actions")).toHaveLength(0)
    expect(page().queryByRole("dialog")).toBeNull()

    const first = rowButton("Subject 1")
    first.focus()
    fireEvent.keyDown(first, { key: "j" })
    await waitFor(() => expect(document.activeElement?.textContent).toContain("Subject 2"))
    fireEvent.keyDown(document.activeElement!, { key: "k" })
    await waitFor(() => expect(document.activeElement?.textContent).toContain("Subject 1"))
    fireEvent.keyDown(document.activeElement!, { key: "e" })
    await waitFor(() =>
      expect(fake.callsTo("POST", "/messages/actions")[0]?.body).toEqual({
        messageIds: [summary(1).id],
        action: "archive",
      }),
    )
    fireEvent.keyDown(rowButton("Subject 2"), { key: "?" })
    expect(await page().findByRole("dialog", { name: "Keyboard shortcuts" })).toBeDefined()
  })

  test("asks before loading pictures from the internet", async () => {
    const message = summary(1, { seen: true })
    mailbox(fake, [message])
    fake.on("GET", `/messages/${message.id}`, (call) =>
      json({
        message: fullMessage(message, {
          remoteImages: 2,
          imagesAllowed: call.path.endsWith("?images=allow"),
        }),
      }),
    )
    renderPage(<MailApp />)
    await userEvent.click(await page().findByRole("button", { name: /Subject 1/ }))
    await userEvent.click(await page().findByRole("button", { name: "Load pictures" }))
    await waitFor(() =>
      expect(page().getByTitle("Message text").getAttribute("src")).toBe(
        `/api/components/mail/messages/${message.id}/document?images=allow`,
      ),
    )
    expect(page().queryByRole("button", { name: /Always for/ })).toBeNull()
  })

  test("keeps the reader's toolbar and shortcuts in step with the message", async () => {
    const first = summary(1)
    mailbox(fake, [first, summary(2)])
    fake.on("POST", "/messages/actions", () => json({ applied: 1 }))
    // The server has marked it read by the time the reader loads it.
    fake.on("GET", `/messages/${first.id}`, () =>
      json({ message: fullMessage({ ...first, seen: true }) }),
    )
    renderPage(<MailApp />)
    await userEvent.click(await page().findByRole("button", { name: /Subject 1/ }))
    await page().findByRole("heading", { name: "Subject 1" })
    const actions = () => fake.callsTo("POST", "/messages/actions").map((call) => call.body)
    await waitFor(() => expect(actions()).toEqual([{ messageIds: [first.id], action: "read" }]))
    const toolbar = within(page().getByRole("toolbar", { name: "Message actions" }))
    // Opening marked it read, so the reader offers the way back.
    await userEvent.click(toolbar.getByRole("button", { name: "Mark as unread" }))
    expect(toolbar.getByRole("button", { name: "Mark as read" })).toBeDefined()
    const star = toolbar.getByRole("button", { name: "Star" })
    await userEvent.click(star)
    expect(star.getAttribute("aria-pressed")).toBe("true")
    await userEvent.click(star)
    expect(star.getAttribute("aria-pressed")).toBe("false")
    fireEvent.keyDown(document.querySelector("[data-mail-reader]")!, { key: "u" })
    fireEvent.keyDown(document.querySelector("[data-mail-reader]")!, { key: "s" })
    await waitFor(() =>
      expect(actions()).toEqual(
        ["read", "unread", "star", "unstar", "read", "star"].map((action) => ({
          messageIds: [first.id],
          action,
        })),
      ),
    )
  })

  test("opens a single message without asking for a conversation", async () => {
    const message = summary(2)
    mailbox(fake, [message])
    fake.on("GET", `/folders/${INBOX.id}/messages`, () =>
      json({ messages: [message], nextCursor: null }),
    )
    renderPage(<MailApp />)
    await page().findByRole("list", { name: "Inbox" })
    const listShows = async (name: string) => {
      await userEvent.click(page().getByRole("button", { name: "View options" }))
      await userEvent.click(await page().findByRole("menuitemradio", { name }))
      await userEvent.keyboard("{Escape}")
    }
    await listShows("Messages")
    try {
      await waitFor(() =>
        expect(fake.callsTo("GET", `/folders/${INBOX.id}/messages`)).toHaveLength(1),
      )
      await userEvent.click(rowButton("Subject 2"))
      expect(await page().findByText("sender2@example.org")).toBeDefined()
      expect(fake.calls.filter((call) => call.path.startsWith("/threads/"))).toEqual([])
    } finally {
      await listShows("Conversations")
    }
  })

  test("searches with the server's operators", async () => {
    mailbox(fake, [summary(1)])
    fake.on("GET", "/search", () => json({ messages: [summary(3)], nextCursor: null }))
    renderPage(<MailApp />)
    await page().findByRole("list", { name: "Inbox" })
    await userEvent.type(
      page().getByRole("searchbox", { name: "Search mail" }),
      "from:ana has:attachment{Enter}",
    )
    const results = await page().findByRole("list", { name: "Search results" })
    expect(within(results).getByText("Subject 3")).toBeDefined()
    expect(fake.callsTo("GET", "/search")[0]?.path).toBe(
      `/search?q=${encodeURIComponent("from:ana has:attachment").replaceAll("%20", "+")}`,
    )
  })
})
