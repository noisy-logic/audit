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
    await expect(guest.getByText("It may have been deleted or moved.")).toHaveCount(1)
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

test("the addresses that lead on open at once, by full load and by click", async ({ page }) => {
  const failures: string[] = []
  page.on("pageerror", (error) => failures.push(error.message))
  page.on("console", (message) => {
    if (message.type() === "error" && message.text().includes("call stack"))
      failures.push(message.text())
  })
  const channel = await api<{ id: string }>(page.request, "POST", "/api/chat/channels", {
    name: unique("lands-here").toLowerCase().replaceAll(" ", "-"),
    kind: "public",
  })
  await page.goto(`/c/${channel.id}`)
  await expect(page.getByRole("region", { name: /^Messages in / })).toBeVisible()

  // `/chat` leads to the conversation last read.
  await page.goto("/chat", { waitUntil: "commit" })
  await expect(page).toHaveURL(new RegExp(`/c/${channel.id}$`))
  await page.goto("/")
  await page
    .getByRole("navigation", { name: "Workspace", exact: true })
    // Chat's own entry, with or without its count: a project named "Chat …" is listed there too.
    .getByRole("link", { name: /^Chat/ })
    .and(page.locator('[href="/chat"]'))
    .click()
  await expect(page).toHaveURL(new RegExp(`/c/${channel.id}$`))

  // A task's id leads to its address in its project.
  const project = await api<{ id: string; slug: string }>(page.request, "POST", "/api/projects", {
    name: unique("Leads on"),
  })
  const [board] = await api<ReadonlyArray<{ id: string }>>(
    page.request,
    "GET",
    `/api/projects/${project.id}/boards`,
  )
  const task = await api<{ id: string; number: number }>(
    page.request,
    "POST",
    `/api/boards/${board?.id}/tasks`,
    { title: unique("Opened by id") },
  )
  await page.goto(`/t/${task.id}`, { waitUntil: "commit" })
  await expect(page).toHaveURL(new RegExp(`/p/${project.slug}/t/${task.number}$`))
  expect(failures).toEqual([])
})
