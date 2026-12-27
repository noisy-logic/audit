import { expect, test, type Page } from "@playwright/test"
import {
  BASE_URL,
  CALENDAR_API,
  api,
  anotherMember,
  enableCalendar,
  newMember,
  randomProjectKey,
  unique,
} from "./helpers.ts"
import { readFile } from "node:fs/promises"
import { storedZip, zipEntryNames } from "./support/zip.ts"

/** The workspace's top-level docs space. */
const SPACE_ID = "018f0000-0000-7000-8000-000000000001"

interface Created {
  readonly id: string
  readonly title: string
  readonly version: number
}
interface Project {
  readonly id: string
  readonly key: string
}
interface Task {
  readonly id: string
  readonly key: string
  readonly number: number
  readonly title: string
  readonly version: number
}

const project = async (page: Page, visibility?: "restricted") => {
  const key = randomProjectKey()
  return api<Project>(page.request, "POST", "/api/projects", {
    key,
    name: unique(`Flows ${key}`),
    ...(visibility === undefined ? {} : { visibility }),
  })
}

const task = async (page: Page, projectId: string, title: string) => {
  const boards = await api<ReadonlyArray<{ id: string }>>(
    page.request,
    "GET",
    `/api/projects/${projectId}/boards`,
  )
  return api<Task>(page.request, "POST", `/api/boards/${boards[0]?.id}/tasks`, { title })
}

const importDoc = (page: Page, parentId: string, title: string, markdown: string) =>
  api<Created>(page.request, "POST", "/api/docs/import", { parentId, title, markdown })

/** Requests the page makes to `path` (exactly, without the query). */
const countRequests = (page: Page, path: string) => {
  const seen: string[] = []
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === path) seen.push(request.method())
  })
  return seen
}

/** Whether the page opened a collaboration socket. */
const collabSockets = (page: Page) => {
  const opened: string[] = []
  page.on("websocket", (socket) => {
    if (socket.url().includes("/collab")) opened.push(socket.url())
  })
  return opened
}

test.describe("what cannot be opened says so once", () => {
  test("a doc without access and a deleted doc", async ({ page, browser }) => {
    const hidden = await api<Created>(page.request, "POST", "/api/docs", {
      parentId: SPACE_ID,
      title: unique("Flows hidden doc"),
    })
    await api(page.request, "POST", `/api/docs/${hidden.id}/restricted`, { restricted: true })
    const gone = await api<Created>(page.request, "POST", "/api/docs", {
      parentId: SPACE_ID,
      title: unique("Flows deleted doc"),
    })
    const deleted = await page.request.post(`/api/docs/${gone.id}/delete`, {
      data: {},
      headers: { origin: BASE_URL },
    })
    expect(deleted.ok()).toBe(true)

    const member = await anotherMember(page, browser)
    try {
      for (const doc of [hidden, gone]) {
        const reads = countRequests(member.page, `/api/docs/${doc.id}`)
        const sockets = collabSockets(member.page)
        await member.page.goto(`/docs/${doc.id}`)
        await expect(member.page.getByText("That item no longer exists.")).toHaveCount(0)
        await expect(member.page.getByText("You can’t open this document")).toBeVisible()
        await expect(
          member.page.getByRole("navigation", { name: "Open documents" }).getByText("Untitled"),
        ).toHaveCount(0)
        await member.page.waitForTimeout(1500)
        expect(reads).toHaveLength(1)
        expect(sockets).toEqual([])
        await expect(member.page.getByText(doc.title)).toHaveCount(0)
      }
    } finally {
      await member.context.close()
    }
  })

  test("a task, channel and event without access", async ({ page, browser }) => {
    await enableCalendar(page.request)
    const hiddenProject = await project(page, "restricted")
    const hiddenTask = await task(page, hiddenProject.id, unique("Flows hidden task"))
    const channel = await api<{ id: string }>(page.request, "POST", "/api/chat/channels", {
      name: unique("flows-hidden").toLowerCase().replaceAll(" ", "-"),
      kind: "private",
    })
    const calendar = await api<{ id: string }>(page.request, "POST", `${CALENDAR_API}/calendars`, {
      name: unique("Flows private"),
      color: "#336699",
      teamId: null,
    })
    const event = await api<{ eventId: string }>(
      page.request,
      "POST",
      `${CALENDAR_API}/calendars/${calendar.id}/events`,
      {
        title: unique("Flows hidden event"),
        startsAt: new Date(Date.now() + 86_400_000).toISOString(),
        endsAt: new Date(Date.now() + 90_000_000).toISOString(),
        allDay: false,
        timezone: "UTC",
        rrule: null,
        location: "",
        description: null,
        attendees: [],
        reminders: [],
      },
    )

    const member = await newMember(page, browser, "Outsider")
    const { page: guest } = member
    try {
      const taskReads = countRequests(guest, `/api/tasks/${hiddenTask.id}`)
      await guest.goto(`/p/${hiddenProject.key}/t/${hiddenTask.number}`)
      await expect(guest.locator("main")).toContainText(/not found|cannot see/)
      expect(await guest.locator("main").innerText()).not.toMatch(
        /That item no longer exists[\s\S]*That item no longer exists/,
      )
      await expect(guest.getByText(hiddenTask.title)).toHaveCount(0)
      await guest.waitForTimeout(1500)
      expect(taskReads.length).toBeLessThanOrEqual(1)

      const channelReads = countRequests(guest, `/api/chat/channels/${channel.id}`)
      await guest.goto(`/c/${channel.id}`)
      await expect(guest.getByText("You can’t open this conversation")).toHaveCount(1)
      await guest.waitForTimeout(1500)
      expect(channelReads).toHaveLength(1)

      await guest.goto(`/x/calendar/?event=${event.eventId}`)
      await expect(guest.getByRole("dialog")).toHaveCount(0)
      await expect(guest.getByText("Event not found")).toHaveCount(1)
    } finally {
      await member.context.close()
    }
  })
})

test("a member copies a doc's hidden links as Restricted item, and pasting back keeps them", async ({
  page,
  browser,
}) => {
  const secret = await api<Created>(page.request, "POST", "/api/docs", {
    parentId: SPACE_ID,
    title: unique("Flows Zebra secret"),
  })
  await api(page.request, "POST", `/api/docs/${secret.id}/restricted`, { restricted: true })
  const source = await importDoc(
    page,
    SPACE_ID,
    unique("Flows leak source"),
    `Linking [[${secret.title}]] here.\n`,
  )
  const member = await newMember(page, browser, "Copier")
  try {
    await member.page.goto(`/docs/${source.id}`)
    const editor = member.page.locator(".ProseMirror").first()
    await expect(editor).toContainText("Restricted item")
    await editor.click()
    await member.page.keyboard.press("ControlOrMeta+a")
    await member.page.keyboard.press("ControlOrMeta+c")
    const copied = await member.page.evaluate(async () => {
      const items = await navigator.clipboard.read()
      const out: string[] = []
      for (const item of items)
        for (const type of item.types) out.push(await (await item.getType(type)).text())
      return out.join("\n")
    })
    expect(copied).toContain("Restricted item")
    expect(copied).not.toContain("Zebra")

    // Pasted back at the end, the copy links the same doc, under its own title for the owner.
    await member.page.keyboard.press("ControlOrMeta+End")
    await member.page.keyboard.press("Enter")
    await member.page.keyboard.press("ControlOrMeta+v")
    await expect(editor.getByText("Restricted item")).toHaveCount(2)
    await expect
      .poll(async () => {
        const response = await page.request.get(`/api/docs/${source.id}/export/md?mode=lossless`)
        return (await response.text()).split(`[[${secret.title}]]`).length - 1
      })
      .toBe(2)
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

test("a key typed right after Enter in a new note's title goes to the note, on a slow device", async ({
  page,
}) => {
  const client = await page.context().newCDPSession(page)
  await client.send("Emulation.setCPUThrottlingRate", { rate: 6 })
  try {
    for (let round = 0; round < 3; round++) {
      const doc = await api<Created>(page.request, "POST", "/api/docs", {
        parentId: SPACE_ID,
        title: "Untitled",
      })
      await page.goto(`/docs/${doc.id}`)
      const title = page.getByRole("textbox", { name: "Document title" })
      await title.click()
      await page.keyboard.press("ControlOrMeta+a")
      await page.keyboard.type("Slow title")
      await page.keyboard.press("Enter")
      await page.keyboard.type("Body")
      await expect(title).toHaveValue("Slow title")
      await expect(page.locator(".ProseMirror").first()).toContainText("Body")
    }
  } finally {
    await client.send("Emulation.setCPUThrottlingRate", { rate: 1 })
  }
})

test.describe("everyday flows", () => {
  test("c on the board quick-adds a card in the focused column", async ({ page }) => {
    const created = await project(page)
    await page.goto(`/p/${created.key}/board`)
    const todo = page.getByRole("region", { name: "To do", exact: true })
    await expect(todo).toBeVisible()
    await page.locator("body").press("c")
    const input = page.locator(`input[aria-label^="Add a task to "]:focus`)
    await expect(input).toHaveCount(1)
    const title = unique("From the c key")
    await input.fill(title)
    await input.press("Enter")
    await expect(page.getByRole("button", { name: title, exact: true })).toBeVisible()
  })

  test("a click on an empty month cell starts an event on that day", async ({ page }) => {
    await enableCalendar(page.request)
    await page.goto("/x/calendar/?view=month")
    await expect(page.getByRole("button", { name: "New event" }).first()).toBeVisible()
    await page.locator("body").press("m")
    const day = page.getByRole("group", { name: /15/ }).first()
    await expect(day).toBeVisible()
    const box = await day.boundingBox()
    if (box === null) throw new Error("no day")
    // Below the day number, clear of the next week (rows share the height, so a cell may be cut).
    await page.mouse.click(box.x + box.width / 2, box.y + 40)
    const dialog = page.getByRole("dialog", { name: "New event" })
    await expect(dialog).toBeVisible()
    await expect(dialog.getByLabel("Title", { exact: true })).toBeFocused()
    // The start date field shows the day in the reader's language, e.g. "Dec 15, 2026".
    await expect(dialog.locator("#event-start-date")).toContainText(/\b15\b/)
  })

  test("docs reorder by dragging between rows, and the order stays", async ({ page }) => {
    const created = await project(page)
    const titles = ["One", "Two", "Three"].map((name) => unique(`Order ${name}`))
    const docs: Created[] = []
    for (const title of titles)
      docs.push(
        await api<Created>(page.request, "POST", "/api/docs", { parentId: created.id, title }),
      )
    await page.goto(`/p/${created.key}/docs/${docs[0]?.id}`)
    const tree = page.getByRole("tree", { name: "Documents", exact: true })
    const row = (title: string) => tree.getByRole("treeitem", { name: title, exact: true })
    const from = (await row(titles[2] ?? "").boundingBox())!
    const to = (await row(titles[0] ?? "").boundingBox())!
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
    await page.mouse.down()
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2 + 10, { steps: 5 })
    await page.mouse.move(to.x + to.width / 2, to.y + 2, { steps: 10 })
    await page.mouse.up()
    const order = async () =>
      (
        await api<ReadonlyArray<{ id: string; parentId: string; title: string }>>(
          page.request,
          "GET",
          `/api/projects/${created.id}/docs`,
        )
      )
        .filter((doc) => doc.parentId === created.id)
        .map((doc) => doc.title)
    await expect.poll(order).toEqual([titles[2], titles[0], titles[1]])
    await page.reload()
    await expect(tree.getByRole("treeitem").first()).toHaveAccessibleName(titles[2] ?? "")
  })

  test("a vault exported and imported again keeps its notes and links", async ({ page }) => {
    const created = await project(page)
    const vault = unique("Round")
    await page.goto(`/p/${created.key}/docs`)
    const importZip = async (zip: Buffer, name: string) => {
      await page.getByRole("button", { name: "Vault import and export" }).click()
      await page.getByRole("menuitem", { name: "Import vault…" }).click()
      const dialog = page.getByRole("dialog", { name: "Import vault" })
      await dialog
        .locator('input[type="file"]')
        .setInputFiles({ name: `${name}.zip`, mimeType: "application/zip", buffer: zip })
      await dialog.getByRole("button", { name: "Import", exact: true }).click()
      await expect(dialog.getByLabel("Unresolved links: 0")).toBeVisible({ timeout: 30_000 })
      await expect(dialog.getByLabel(/^Notes: [23]$/)).toBeVisible()
      await dialog.getByRole("button", { name: "Open imported doc" }).click()
    }
    await importZip(
      storedZip({
        [`${vault}/A.md`]: "See [[B]] and [[B#Heading]].\n",
        [`${vault}/B.md`]: "# Heading\n\nBody of B.\n",
      }),
      vault,
    )
    const tree = page.getByRole("tree", { name: "Documents" })
    await tree.getByRole("button", { name: `Actions for ${vault}`, exact: true }).click()
    await page.getByRole("menuitem", { name: "Export", exact: true }).click()
    const download = page.waitForEvent("download")
    await page.getByRole("menuitem", { name: "Obsidian vault (.zip)" }).click()
    const exported = await (await download).path()
    const zip = await readFile(exported)
    const names = zipEntryNames(zip)
    expect(names.some((name) => name.endsWith("/A.md"))).toBe(true)
    expect(names.some((name) => name.endsWith("/B.md"))).toBe(true)
    await importZip(zip, `${vault} again`)
    await tree.getByRole("link", { name: "A", exact: true }).last().click()
    const editor = page.locator(".ProseMirror").first()
    await editor.locator("a[data-link-chip]").filter({ hasText: /^B$/ }).first().click()
    await expect(
      page.locator(".ProseMirror").first().getByRole("heading", { name: "Heading" }),
    ).toBeVisible()
  })

  test("renaming a task and a channel shows in an open doc at once", async ({ page }) => {
    const created = await project(page)
    const linked = await task(page, created.id, unique("Before rename task"))
    const channelName = unique("before-room").toLowerCase().replaceAll(" ", "-")
    const channel = await api<{ id: string; version: number }>(
      page.request,
      "POST",
      "/api/chat/channels",
      { name: channelName, kind: "public" },
    )
    const doc = await importDoc(
      page,
      created.id,
      unique("Live names"),
      `Task [[${linked.key}]] and channel [[~${channelName}]].\n`,
    )
    await page.goto(`/p/${created.key}/docs/${doc.id}`)
    const editor = page.locator(".ProseMirror").first()
    await expect(editor).toContainText(linked.title)
    await expect(editor).toContainText(channelName)
    const taskTitle = unique("After rename task")
    const room = unique("after-room").toLowerCase().replaceAll(" ", "-")
    await api(page.request, "PATCH", `/api/tasks/${linked.id}`, {
      title: taskTitle,
      version: linked.version,
    })
    await api(page.request, "PATCH", `/api/chat/channels/${channel.id}`, {
      name: room,
      version: channel.version,
    })
    await expect(editor).toContainText(taskTitle, { timeout: 15_000 })
    await expect(editor).toContainText(room, { timeout: 15_000 })
  })

  test("a doc tab's menu pins, copies the link and closes", async ({ page }) => {
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"])
    const first = await importDoc(page, SPACE_ID, unique("Tab menu one"), "One.")
    const second = await importDoc(page, SPACE_ID, unique("Tab menu two"), "Two.")
    await page.goto(`/docs/${first.id}`)
    await expect(page.locator(".ProseMirror").first()).toContainText("One.")
    await page.goto(`/docs/${second.id}`)
    await expect(page.locator(".ProseMirror").first()).toContainText("Two.")
    const tabs = page.getByRole("navigation", { name: "Open documents" })
    await tabs.getByRole("link", { name: first.title }).click({ button: "right" })
    const menu = page.getByRole("menu")
    await expect(menu).toBeVisible()
    await page.getByRole("menuitem", { name: /^Pin/ }).click()
    await tabs.getByRole("link", { name: first.title }).click({ button: "right" })
    await page.getByRole("menuitem", { name: "Copy link", exact: true }).click()
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain(first.id)
    await tabs.getByRole("link", { name: second.title }).click({ button: "right" })
    await page.getByRole("menuitem", { name: "Close", exact: true }).click()
    await expect(tabs.getByRole("link", { name: second.title })).toHaveCount(0)
    await expect(page).toHaveURL(new RegExp(first.id))
  })
})

test("a task's due date is picked from the app's own date picker, weeks from Monday, and cleared", async ({
  page,
}) => {
  const created = await project(page)
  const item = await task(page, created.id, unique("Dated task"))
  await page.goto(`/p/${created.key}/t/${item.key.slice(item.key.lastIndexOf("-") + 1)}`)
  const due = page.getByRole("button", { name: "Due date", exact: true })
  await expect(due).toHaveText("None")
  await due.click()
  const picker = page.getByRole("dialog", { name: "Choose a date" })
  await expect(picker.getByRole("columnheader").first()).toHaveAttribute("abbr", "Monday")
  await picker.getByRole("button", { pressed: false }).filter({ hasText: /^15$/ }).first().click()
  await expect(due).toHaveText(/\b15\b/)
  await expect
    .poll(
      async () =>
        (await api<{ dueAt: string | null }>(page.request, "GET", `/api/tasks/${item.id}`)).dueAt,
    )
    .toMatch(/-15T/)
  await due.click()
  await picker.getByRole("button", { name: "Clear", exact: true }).click()
  await expect(due).toHaveText("None")
  await expect(due).toBeFocused()
})
