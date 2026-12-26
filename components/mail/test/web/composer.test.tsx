import "../../../../apps/web/test/dom.ts"
import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { act, cleanup, fireEvent, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import type { Draft } from "../../src/web/types.ts"
import {
  account,
  draft,
  type FakeHost,
  installHost,
  json,
  LIMITS,
  refusal,
  renderPage,
} from "./harness.tsx"

// Kit parts use Lingui macros: loaded after dom.ts registers their stand-in.
const { ComposePage } = await import("../../src/web/pages/compose.tsx")

let fake: FakeHost

beforeEach(() => {
  fake = installHost()
})
afterEach(cleanup)

const page = () => within(document.body)

const serve = (initial: Draft) => {
  let current = initial
  fake
    .on("GET", "/accounts", () => json({ accounts: [account()], limits: LIMITS }))
    .on("GET", `/drafts/${initial.id}`, () => json({ draft: current }))
    .on("GET", "/contacts", () =>
      json({ contacts: [{ name: "Bruno Lima", address: "bruno@example.org", source: "mail" }] }),
    )
    .on("PATCH", `/drafts/${initial.id}`, (call) => {
      current = { ...current, ...(call.body as Partial<Draft>), state: "draft" }
      return json({ draft: current })
    })
    .on("POST", `/drafts/${initial.id}/send`, () => {
      current = { ...current, state: "queued", sendAt: new Date(Date.now() + 10_000).toISOString() }
      return json({ draft: current }, 202)
    })
    .on("POST", `/drafts/${initial.id}/undo`, () => {
      current = { ...current, state: "draft", sendAt: null }
      return json({ draft: current })
    })
}

const open = (id: string) =>
  renderPage(<ComposePage params={{ draftId: id }} search={new URLSearchParams()} />)

describe("the composer", () => {
  test("saves as you type, suggests recipients, and sends with an undo", async () => {
    const start = draft()
    serve(start)
    open(start.id)
    const to = await page().findByRole("combobox", { name: "To" })
    await userEvent.type(to, "bru")
    await userEvent.click(await page().findByRole("option", { name: /Bruno Lima/ }))
    await userEvent.type(page().getByRole("textbox", { name: "Subject" }), "Plans")
    await userEvent.type(page().getByRole("textbox", { name: "Message" }), "See you at nine.")
    expect(page().getByText("Not saved yet")).toBeDefined()
    expect(await page().findByText("Saved", {}, { timeout: 3000 })).toBeDefined()
    expect(fake.callsTo("PATCH", `/drafts/${start.id}`).at(-1)?.body).toEqual({
      to: [{ name: "Bruno Lima", address: "bruno@example.org" }],
      cc: [],
      bcc: [],
      subject: "Plans",
      text: "See you at nine.",
    })
    await userEvent.click(page().getByRole("button", { name: "Send" }))
    await waitFor(() => expect(fake.navigations).toEqual(["/"]))
    const toast = fake.toasts.at(-1)!
    expect(toast.message).toMatch(/^Sending in (9|10) seconds\.$/)
    act(() => toast.action!.run())
    await waitFor(() => expect(fake.navigations.at(-1)).toBe(`/compose/${start.id}`))
    expect(fake.callsTo("POST", `/drafts/${start.id}/undo`)).toHaveLength(1)
  })

  test("adds the address typed, not a suggestion for what was typed before", async () => {
    const start = draft()
    serve(start)
    fake.on("GET", "/contacts", () =>
      json({ contacts: [{ name: "Alice Prado", address: "alice@example.org", source: "mail" }] }),
    )
    open(start.id)
    const to = await page().findByRole("combobox", { name: "To" })
    await userEvent.type(to, "al")
    await page().findByRole("option", { name: /Alice Prado/ })
    // Finishing the address and pressing Enter within the suggestion delay.
    await userEvent.type(to, "bert@x.com{Enter}")
    const chips = within(page().getByRole("list", { name: "To recipients" }))
    expect(chips.getAllByRole("listitem").map((chip) => chip.textContent)).toEqual(["albert@x.com"])

    // Enter on a partial address still takes the suggestion.
    await userEvent.type(to, "al")
    await page().findByRole("option", { name: /Alice Prado/ })
    await userEvent.type(to, "{Enter}")
    expect(chips.getAllByRole("listitem").map((chip) => chip.textContent)).toEqual([
      "albert@x.com",
      "Alice Prado",
    ])
  })

  test("takes a change made elsewhere while nothing is unsaved", async () => {
    const start = draft({ subject: "Old" })
    serve(start)
    const { client } = open(start.id)
    const subject = await page().findByRole("textbox", { name: "Subject" })
    expect((subject as HTMLInputElement).value).toBe("Old")
    // Another tab renames it.
    fake.on("GET", `/drafts/${start.id}`, () => json({ draft: { ...start, subject: "New" } }))
    await act(() => client.invalidateQueries())
    await waitFor(() => expect((subject as HTMLInputElement).value).toBe("New"))
    await userEvent.type(page().getByRole("textbox", { name: "Message" }), "Hi")
    expect(await page().findByText("Saved", {}, { timeout: 3000 })).toBeDefined()
    expect(fake.callsTo("PATCH", `/drafts/${start.id}`).at(-1)?.body).toMatchObject({
      subject: "New",
      text: "Hi",
    })
  })

  test("sends once however often Ctrl+Enter is pressed, and never a queued message", async () => {
    const start = draft({ to: [{ address: "bruno@example.org" }] })
    serve(start)
    open(start.id)
    const message = await page().findByRole("textbox", { name: "Message" })
    fireEvent.keyDown(message, { key: "Enter", ctrlKey: true })
    fireEvent.keyDown(message, { key: "Enter", ctrlKey: true })
    await waitFor(() => expect(fake.navigations).toEqual(["/"]))
    expect(fake.callsTo("POST", `/drafts/${start.id}/send`)).toHaveLength(1)
    cleanup()

    const queued = draft({ id: "d1d1d1d1-0000-4000-8000-000000000002", state: "queued" })
    serve(queued)
    open(queued.id)
    await page().findByRole("button", { name: "Undo" })
    fireEvent.keyDown(page().getByRole("textbox", { name: "Message" }), {
      key: "Enter",
      ctrlKey: true,
    })
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(fake.callsTo("POST", `/drafts/${queued.id}/send`)).toHaveLength(0)
    expect(fake.callsTo("PATCH", `/drafts/${queued.id}`)).toHaveLength(0)
  })

  test("stops saving once the server says the message can no longer change", async () => {
    const start = draft()
    serve(start)
    let state: Draft["state"] = "draft"
    fake
      .on("GET", `/drafts/${start.id}`, () => json({ draft: { ...start, state } }))
      .on("PATCH", `/drafts/${start.id}`, () => {
        state = "queued"
        return refusal(409, "not_editable", "The message is being sent")
      })
    open(start.id)
    await userEvent.type(await page().findByRole("textbox", { name: "Subject" }), "Late")
    expect(
      await page().findByText(
        "This message is being sent and cannot be changed now.",
        {},
        {
          timeout: 3000,
        },
      ),
    ).toBeDefined()
    await page().findByRole("button", { name: "Undo" })
    // The retry would come after five seconds.
    await new Promise((resolve) => setTimeout(resolve, 5_500))
    expect(fake.callsTo("PATCH", `/drafts/${start.id}`)).toHaveLength(1)
  }, 10_000)

  test("does not send without a recipient", async () => {
    const start = draft()
    serve(start)
    open(start.id)
    await userEvent.click(await page().findByRole("button", { name: "Send" }))
    expect(await page().findByText("Add at least one recipient.")).toBeDefined()
    expect(fake.callsTo("POST", `/drafts/${start.id}/send`)).toHaveLength(0)
  })

  test("explains a message that may or may not have left, and lets it be sent again", async () => {
    const start = draft({
      state: "unknown",
      to: [{ address: "bruno@example.org" }],
      subject: "Contract",
      text: "Attached.",
    })
    serve(start)
    open(start.id)
    expect(await page().findByText("This message may or may not have been sent")).toBeDefined()
    expect(page().getByText(/Mail does not send it again by itself/)).toBeDefined()
    expect(page().getByText(/Look in your Sent folder/)).toBeDefined()
    expect(page().getByRole("button", { name: "Send again" })).toBeDefined()
    // Opening it changes nothing on the server: only an edit or a send does.
    expect(fake.callsTo("PATCH", `/drafts/${start.id}`)).toHaveLength(0)
  })

  test("explains a message that could not be sent", async () => {
    const start = draft({
      state: "failed",
      to: [{ address: "bruno@example.org" }],
      lastError: "550 Mailbox unavailable",
    })
    serve(start)
    open(start.id)
    expect(await page().findByText("Not sent")).toBeDefined()
    expect(page().getByText("550 Mailbox unavailable")).toBeDefined()
    expect(
      page().getByText(/Check the recipients and that your account is connected/),
    ).toBeDefined()
  })

  test("refuses a file larger than a message may carry before uploading it", async () => {
    const start = draft()
    serve(start)
    open(start.id)
    await page().findByRole("button", { name: "Send" })
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!
    const big = new File([new Uint8Array(LIMITS.attachmentBytes + 1)], "video.mov", {
      type: "video/quicktime",
    })
    await userEvent.upload(input, big)
    expect(
      await page().findByText("Too large: a message can carry 25MB of attachments in all."),
    ).toBeDefined()
  })
})
