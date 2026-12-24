import "../../../../apps/web/test/dom.ts"
import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { act, cleanup, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import type { Draft } from "../../src/web/types.ts"
import { account, draft, type FakeHost, installHost, json, LIMITS, renderPage } from "./harness.tsx"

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
      await page().findByText("Too large: a message can carry 25 MB of attachments in all."),
    ).toBeDefined()
  })
})
