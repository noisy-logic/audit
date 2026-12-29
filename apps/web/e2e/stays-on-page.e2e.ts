/**
 * Nothing leaves the screen because something beside it loads. A query read before its first
 * answer suspends the nearest `Suspense` above the reader: opening a thread, a dialog or a pane
 * then took the whole conversation, page or explorer off for a moment, with the focus and the
 * scroll positions. Each test opens one of the commonest things with every answer 300 ms late
 * (a reload before each, so nothing is cached) and expects no part of the page larger than
 * 40 × 40 px, nor the focus, to have gone and come back (`support/suspend-watch.ts`).
 */
import { expect, test, type Page, type Request } from "@playwright/test"
import { anotherMember, api, paragraph, unique } from "./helpers.ts"
import { createProject, createTask, userIdOf } from "./home-shared.ts"
import { takeSuspends, watchSuspends } from "./support/suspend-watch.ts"

/**
 * Every answer of the API 300 ms late, the detector installed, and a way to wait until no answer
 * is on its way (event streams stay open and are not counted).
 */
const slowPage = async (page: Page) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await watchSuspends(page)
  const waiting = new Set<Request>()
  page.on("request", (request) => {
    if (
      new URL(request.url()).pathname.startsWith("/api/") &&
      request.resourceType() !== "eventsource"
    )
      waiting.add(request)
  })
  page.on("requestfinished", (request) => waiting.delete(request))
  page.on("requestfailed", (request) => waiting.delete(request))
  await page.route("**/api/**", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 300))
    await route.fallback()
  })
  /** No answer on its way, twice 400 ms apart: an answer often asks for the next. */
  const answered = async () => {
    for (let round = 0; round < 2; round++) {
      await expect.poll(() => waiting.size, { timeout: 15_000 }).toBe(0)
      await page.waitForTimeout(400)
    }
  }
  return answered
}

/** Runs `open` once the page has settled and expects nothing to have left and come back. */
const staysWhile = async (page: Page, answered: () => Promise<void>, open: () => Promise<void>) => {
  await answered()
  await takeSuspends(page)
  await open()
  await answered()
  expect(await takeSuspends(page)).toEqual([])
}

const newChannel = async (page: Page) => {
  const channel = await api<{ id: string }>(page.request, "POST", "/api/chat/channels", {
    name: unique("stays").toLowerCase().replaceAll(" ", "-"),
    kind: "public",
  })
  const root = await api<{ id: string }>(
    page.request,
    "POST",
    `/api/chat/channels/${channel.id}/messages`,
    { body: paragraph(unique("Root")) },
  )
  await api(page.request, "POST", `/api/chat/channels/${channel.id}/messages`, {
    body: paragraph(unique("A reply")),
    threadRootId: root.id,
  })
  await api(page.request, "POST", `/api/chat/messages/${root.id}/pin`)
  return channel
}

test("opening a thread keeps the conversation and the focus on the screen", async ({ page }) => {
  const answered = await slowPage(page)
  const channel = await newChannel(page)
  await page.goto(`/c/${channel.id}`)
  const root = page.getByRole("article").first()
  await expect(root).toBeVisible()
  await staysWhile(page, answered, async () => {
    await root.hover()
    await root.getByRole("button", { name: "Reply", exact: true }).click()
    await expect(page.getByRole("complementary", { name: "Thread", exact: true })).toBeVisible()
  })
})

test("the dialogs of the channel list keep the conversation on the screen", async ({ page }) => {
  const answered = await slowPage(page)
  const channel = await newChannel(page)
  for (const name of ["New message", "Browse channels", "New channel"]) {
    await page.goto(`/c/${channel.id}`)
    await expect(page.getByRole("article").first()).toBeVisible()
    await staysWhile(page, answered, async () => {
      await page.getByRole("button", { name, exact: true }).first().click()
      await expect(page.getByRole("dialog")).toBeVisible()
    })
  }
})

test("the members and pinned panes keep the conversation on the screen", async ({ page }) => {
  const answered = await slowPage(page)
  const channel = await newChannel(page)
  for (const name of [/^\d+ members?$/, /^Pinned/]) {
    await page.goto(`/c/${channel.id}`)
    await expect(page.getByRole("article").first()).toBeVisible()
    await staysWhile(page, answered, async () => {
      await page.getByRole("button", { name }).first().click()
      await expect(page.getByRole("tablist").last()).toBeVisible()
    })
  }
})

test("opening a doc from the explorer and the side pane's views keep the explorer", async ({
  page,
}) => {
  const answered = await slowPage(page)
  const project = await createProject(page.request, "Stays docs")
  const first = await api<{ id: string; title: string }>(page.request, "POST", "/api/docs", {
    parentId: project.id,
    title: unique("First"),
  })
  const second = await api<{ id: string; title: string }>(page.request, "POST", "/api/docs", {
    parentId: project.id,
    title: unique("Second"),
  })
  await page.goto(`/p/${project.slug}/docs/${first.id}`)
  const tree = page.getByRole("tree", { name: "Docs", exact: true })
  await expect(tree.getByRole("treeitem", { name: second.title, exact: true })).toBeVisible()
  await staysWhile(page, answered, async () => {
    await tree.getByRole("treeitem", { name: second.title, exact: true }).click()
    await expect(page).toHaveURL(new RegExp(second.id))
  })
  const views = page.getByRole("tablist", { name: "Side pane" })
  for (const view of ["Backlinks", "Comments", "History"]) {
    await page.reload()
    await expect(views.getByRole("tab", { name: view, exact: true })).toBeVisible()
    await staysWhile(page, answered, async () => {
      await views.getByRole("tab", { name: view, exact: true }).click()
      await expect(page.getByRole("tabpanel", { name: view })).toBeVisible()
    })
  }
})

test("a task's panel on the board and a new task in My tasks keep the page", async ({ page }) => {
  const answered = await slowPage(page)
  const project = await createProject(page.request, "Stays board")
  const title = unique("Stays task")
  await createTask(page.request, project, title)
  await page.goto(`/p/${project.slug}/board`)
  const card = page.getByRole("button", { name: title, exact: true })
  await expect(card).toBeVisible()
  await staysWhile(page, answered, async () => {
    await card.click()
    await expect(page.getByRole("textbox", { name: "Title", exact: true })).toHaveValue(title)
  })

  await page.goto("/my-tasks")
  await expect(page.getByRole("heading", { name: "My tasks", level: 1 })).toBeVisible()
  await staysWhile(page, answered, async () => {
    await page.getByRole("button", { name: "New task", exact: true }).first().click()
    await expect(page.getByRole("dialog", { name: "New task", exact: true })).toBeVisible()
  })
})

test("a team's members dialog keeps the teams page", async ({ page }) => {
  const answered = await slowPage(page)
  const name = unique("Stays team")
  await api(page.request, "POST", "/api/teams", {
    name,
    slug: name.toLowerCase().replaceAll(" ", "-"),
  })
  await page.goto("/admin/teams")
  await expect(page.getByRole("button", { name, exact: true })).toBeVisible()
  await staysWhile(page, answered, async () => {
    await page.getByRole("button", { name, exact: true }).click()
    await expect(page.getByRole("dialog", { name: `Members of ${name}` })).toBeVisible()
  })
})

test("an inbox item opened beside the list keeps the list", async ({ page, browser }) => {
  const project = await createProject(page.request, "Stays inbox")
  const someone = await anotherMember(page, browser)
  try {
    const inbox = someone.page
    const answered = await slowPage(inbox)
    const title = unique("Stays assigned")
    const task = await createTask(page.request, project, title, {
      assignees: [await userIdOf(someone.context.request)],
    })
    await inbox.goto("/inbox")
    const row = inbox
      .getByRole("list", { name: "Notifications", exact: true })
      .getByRole("link", { name: new RegExp(`^${project.slug}#${task.number} `) })
    await expect(row).toBeVisible({ timeout: 15_000 })
    await staysWhile(inbox, answered, async () => {
      await row.click()
      await expect(
        inbox.getByRole("region", { name: "Opened item" }).getByRole("textbox", {
          name: "Title",
          exact: true,
        }),
      ).toHaveValue(title)
    })
  } finally {
    await someone.context.close()
  }
})

test("a page once drawn stays while the rest of it loads", async ({ page }) => {
  await watchSuspends(page)
  // Answers at different times, as on a busy server: some parts are asked for after the page.
  let requests = 0
  await page.route("**/api/**", async (route) => {
    const wait = 200 + (requests++ % 5) * 200
    await new Promise((resolve) => setTimeout(resolve, wait))
    await route.fallback()
  })
  const project = await createProject(page.request, "Stays drawn")
  await createTask(page.request, project, unique("Stays"))
  for (const path of [
    `/p/${project.slug}/board`,
    `/p/${project.slug}/list`,
    "/admin/roles",
    "/admin/components",
  ]) {
    await page.goto(path)
    await expect(page.getByRole("main")).toBeVisible()
    await page.waitForTimeout(4_000)
    expect(await takeSuspends(page), path).toEqual([])
  }
})

test("the first click on Filter opens its menu on the board, the list and My tasks, the tags answering late", async ({
  page,
}) => {
  const project = await createProject(page.request, "Stays filter")
  await createTask(page.request, project, unique("Filtered"))
  await page.setViewportSize({ width: 1440, height: 900 })
  // Only the tags are slow: the menu asks for them as it opens.
  await page.route("**/api/tags**", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 500))
    await route.fallback()
  })
  for (const path of [`/p/${project.slug}/board`, `/p/${project.slug}/list`, "/my-tasks"]) {
    await page.goto(path)
    const filter = page.getByRole("button", { name: "Filter", exact: true })
    await expect(filter).toBeVisible()
    await page.waitForLoadState("networkidle")
    await filter.click()
    await expect(page.getByRole("menu")).toBeVisible()
    await expect(filter).toHaveAttribute("aria-expanded", "true")
    // Still open once the tags are in.
    await page.waitForTimeout(800)
    await expect(page.getByRole("menu")).toBeVisible()
    await page.keyboard.press("Escape")
  }
})
