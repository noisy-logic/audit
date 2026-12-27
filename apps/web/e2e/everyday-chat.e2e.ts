import { expect, test, type Page } from "@playwright/test"
import { api, newMember, unique } from "./helpers.ts"

// The chat parts of `everyday-flows.e2e.ts`, split off with the chat screen.

/** Requests the page makes to `path` (exactly, without the query). */
const countRequests = (page: Page, path: string) => {
  const seen: string[] = []
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === path) seen.push(request.method())
  })
  return seen
}

test("a channel without access says so once, and is asked for once", async ({ page, browser }) => {
  const channel = await api<{ id: string }>(page.request, "POST", "/api/chat/channels", {
    name: unique("flows-hidden").toLowerCase().replaceAll(" ", "-"),
    kind: "private",
  })
  const member = await newMember(page, browser, "Outsider")
  const { page: guest } = member
  try {
    const channelReads = countRequests(guest, `/api/chat/channels/${channel.id}`)
    await guest.goto(`/c/${channel.id}`)
    await expect(guest.getByText("You can’t open this conversation")).toHaveCount(1)
    await guest.waitForTimeout(1500)
    expect(channelReads).toHaveLength(1)
  } finally {
    await member.context.close()
  }
})

test("files dropped anywhere on a channel are attached, and a drop elsewhere stays in the app", async ({
  page,
}) => {
  const channel = await api<{ id: string }>(page.request, "POST", "/api/chat/channels", {
    name: unique("flows-drop").toLowerCase().replaceAll(" ", "-"),
    kind: "public",
  })
  await page.goto(`/c/${channel.id}`)
  const messages = page.getByRole("region", { name: /^Messages in / })
  await expect(messages).toBeVisible()
  const drag = async (selector: string, type: string) =>
    page.evaluate(
      ([target, kind]) => {
        const data = new DataTransfer()
        data.items.add(new File(["dropped body"], "dropped.txt", { type: "text/plain" }))
        const element = document.querySelector(target ?? "") ?? document.body
        const event = new DragEvent(kind ?? "drop", {
          bubbles: true,
          cancelable: true,
          dataTransfer: data,
        })
        element.dispatchEvent(event)
        return event.defaultPrevented
      },
      [selector, type],
    )
  const list = `section[aria-label^="Messages in "]`
  expect(await drag(list, "dragenter")).toBe(false)
  await drag(list, "dragover")
  await expect(page.getByText("Drop files to attach them to your message")).toBeVisible()
  expect(await drag(list, "drop")).toBe(true)
  await expect(page.getByText("Drop files to attach them to your message")).toHaveCount(0)
  await expect(page.getByRole("textbox", { name: /^Message / })).toContainText("dropped.txt")

  // Outside the chat pane the browser never gets the file.
  expect(await drag("nav", "drop")).toBe(true)
  await expect(page).toHaveURL(new RegExp(`/c/${channel.id}`))
})
