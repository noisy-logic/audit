import { expect, test, type APIRequestContext, type Page } from "@playwright/test"
import { anotherMember, api, BASE_URL, unique } from "./helpers.ts"

interface Project {
  readonly id: string
  readonly slug: string
  readonly name: string
  readonly boardId: string
  readonly columns: ReadonlyMap<string, string>
}

interface Created {
  readonly id: string
  readonly number: number
}

/** A project of the person's own with its board's columns by name. */
const project = async (request: APIRequestContext, label: string): Promise<Project> => {
  const name = unique(label)
  const created = await api<{ id: string; slug: string }>(request, "POST", "/api/projects", {
    name,
  })
  const [board] = await api<ReadonlyArray<{ id: string }>>(
    request,
    "GET",
    `/api/projects/${created.id}/boards`,
  )
  const view = await api<{ columns: ReadonlyArray<{ id: string; name: string }> }>(
    request,
    "GET",
    `/api/boards/${board!.id}/view`,
  )
  return {
    ...created,
    name,
    boardId: board!.id,
    columns: new Map(view.columns.map((column) => [column.name, column.id])),
  }
}

/** A write that answers with no body. */
const send = async (request: APIRequestContext, path: string, data: unknown) => {
  const response = await request.post(path, { data, headers: { origin: BASE_URL } })
  if (!response.ok()) throw new Error(`POST ${path} failed: ${response.status()}`)
}

const me = async (request: APIRequestContext) =>
  (await api<{ userId: string }>(request, "GET", "/api/me")).userId

/** A task in `column`, assigned to `assignee`. */
const task = (
  request: APIRequestContext,
  where: Project,
  title: string,
  options: { column?: string; assignee?: string; priority?: string; dueAt?: string } = {},
) =>
  api<Created>(request, "POST", `/api/boards/${where.boardId}/tasks`, {
    title,
    columnId: where.columns.get(options.column ?? "To do"),
    ...(options.assignee === undefined ? {} : { assignees: [options.assignee] }),
    ...(options.priority === undefined ? {} : { priority: options.priority }),
    ...(options.dueAt === undefined ? {} : { dueAt: options.dueAt }),
  })

/** Picks a layout from the switch at the end of the filter bar. */
const layout = (page: Page, name: "Board" | "List") =>
  page.getByRole("radiogroup", { name: "Layout" }).locator("label", { hasText: name }).click()

const column = (page: Page, name: string) => page.getByRole("region", { name, exact: true })
const card = (page: Page, title: string) => page.getByRole("button", { name: title, exact: true })

test("My tasks opens as a board by category; each card names its project and number", async ({
  page,
}) => {
  const where = await project(page.request, "Mine board")
  const owner = await me(page.request)
  const title = unique("On my plate")
  const created = await task(page.request, where, title, { assignee: owner })
  await task(page.request, where, unique("Someone else's"))

  await page.goto(`/my-tasks?projectId=${where.id}`)
  for (const name of ["Backlog", "To do", "In progress"])
    await expect(column(page, name)).toBeVisible()
  // Settled work is folded until opened.
  await expect(page.getByRole("button", { name: "Expand Done", exact: true })).toBeVisible()
  await expect(page.getByRole("button", { name: "Expand Canceled", exact: true })).toBeVisible()

  const todo = column(page, "To do")
  await expect(todo.getByRole("button", { name: title, exact: true })).toBeVisible()
  const item = todo.getByRole("listitem").filter({ has: card(page, title) })
  await expect(item).toContainText(where.name)
  // The project is named once: the card shows #1, and its controls say the full ref.
  await expect(item).not.toContainText(where.slug)
  await expect(item).toContainText(`#${created.number}`)
  await expect(
    item.getByRole("button", { name: `Actions for ${where.slug}#${created.number}`, exact: true }),
  ).toHaveCount(1)
  // Mine by default: someone else's task stays out.
  await expect(page.getByRole("button", { name: /^Someone else's/ })).toHaveCount(0)
  await expect(page.getByRole("button", { name: /^Remove Assignee/ })).toBeVisible()
})

test("switching to the list puts it in the address and is remembered", async ({ page }) => {
  const where = await project(page.request, "Mine list")
  const title = unique("Listed")
  await task(page.request, where, title, { assignee: await me(page.request) })

  await page.goto(`/my-tasks?projectId=${where.id}`)
  await layout(page, "List")
  await expect(page).toHaveURL(/layout=list/)
  const table = page.getByRole("table", { name: "My tasks", exact: true })
  await expect(table.getByRole("button", { name: title, exact: true })).toBeVisible()
  await expect(table.getByRole("cell", { name: "To do", exact: true })).toBeVisible()

  // Opened again without the layout in the address: the list, as last chosen.
  await page.goto(`/my-tasks?projectId=${where.id}`)
  await expect(page.getByRole("table", { name: "My tasks", exact: true })).toBeVisible()
  await expect(page.getByRole("radio", { name: "List", exact: true })).toBeChecked()

  await layout(page, "Board")
  await expect(
    column(page, "To do").getByRole("button", { name: title, exact: true }),
  ).toBeVisible()
})

test("each filter narrows My tasks on the server", async ({ page, browser }) => {
  const where = await project(page.request, "Mine filters")
  const other = await project(page.request, "Mine elsewhere")
  const owner = await me(page.request)
  const stamp = unique("F")
  // The person's day (their profile has the browser's zone), not UTC's.
  const today = new Date().toLocaleDateString("en-CA")
  await task(page.request, where, `${stamp} urgent`, { assignee: owner, priority: "urgent" })
  await task(page.request, where, `${stamp} due today`, {
    assignee: owner,
    dueAt: `${today}T12:00:00.000Z`,
  })
  await task(page.request, where, `${stamp} overdue`, {
    assignee: owner,
    dueAt: "2020-01-01T12:00:00.000Z",
  })
  const tagged = await task(page.request, where, `${stamp} tagged`, { assignee: owner })
  await api(page.request, "PATCH", `/api/tasks/${tagged.id}`, { tags: ["e2e-mine"] })
  const label = await api<{ id: string }>(
    page.request,
    "POST",
    `/api/projects/${where.id}/labels`,
    {
      name: unique("Label"),
      color: "#4f46e5",
    },
  )
  const labelled = await task(page.request, where, `${stamp} labelled`, { assignee: owner })
  await send(page.request, "/api/tasks/bulk/label", {
    taskIds: [labelled.id],
    add: [label.id],
    remove: [],
  })
  await task(page.request, other, `${stamp} other project`, { assignee: owner })
  const someone = await anotherMember(page, browser)
  try {
    const theirId = await me(someone.page.request)
    await task(page.request, where, `${stamp} theirs`, { assignee: theirId })

    const shows = async (query: string, titles: ReadonlyArray<string>) => {
      await page.goto(`/my-tasks?layout=list&text=${encodeURIComponent(stamp)}${query}`)
      const table = page.getByRole("table", { name: "My tasks", exact: true })
      for (const title of titles)
        await expect(
          table.getByRole("button", { name: `${stamp} ${title}`, exact: true }),
        ).toBeVisible()
      await expect(table.getByRole("row")).toHaveCount(titles.length + 1)
    }
    // Text alone: every one of mine, in both projects.
    await shows("", ["urgent", "due today", "overdue", "tagged", "labelled", "other project"])
    await shows(`&projectId=${where.id}`, ["urgent", "due today", "overdue", "tagged", "labelled"])
    await shows("&priority=urgent", ["urgent"])
    await shows("&due=today", ["due today"])
    await shows("&due=overdue", ["overdue"])
    await shows("&tag=e2e-mine", ["tagged"])
    await shows(`&projectId=${where.id}&labelId=${label.id}`, ["labelled"])
    await shows(`&assigneeId=${theirId}`, ["theirs"])
    await shows("&assigneeId=anyone&projectId=" + where.id, [
      "urgent",
      "due today",
      "overdue",
      "tagged",
      "labelled",
      "theirs",
    ])

    // From the filter bar: the pill goes into the address.
    await page.goto(`/my-tasks?layout=list&text=${encodeURIComponent(stamp)}`)
    await page.getByRole("button", { name: "Filter", exact: true }).click()
    await page.getByRole("menuitem", { name: "Priority" }).click()
    await page.getByRole("menuitemradio", { name: "Urgent" }).click()
    await expect(page).toHaveURL(/priority=urgent/)
    const table = page.getByRole("table", { name: "My tasks", exact: true })
    await expect(table.getByRole("row")).toHaveCount(2)
  } finally {
    await someone.context.close()
  }
})

test("a card dropped on another category goes to that category's first column, by mouse", async ({
  page,
}) => {
  const where = await project(page.request, "Mine drag")
  const title = unique("Drag mine")
  await task(page.request, where, title, { assignee: await me(page.request) })
  await page.goto(`/my-tasks?projectId=${where.id}`)

  const from = await column(page, "To do").getByRole("button", { name: title }).boundingBox()
  const to = await column(page, "In progress").boundingBox()
  if (from === null || to === null) throw new Error("columns are not laid out")
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
  await page.mouse.down()
  await page.mouse.move(to.x + to.width / 2, to.y + 120, { steps: 25 })
  await page.mouse.up()
  await expect(column(page, "In progress").getByRole("button", { name: title })).toBeVisible()

  await page.goto(`/p/${where.slug}/board`)
  await expect(column(page, "In progress").getByRole("button", { name: title })).toBeVisible()
})

test("a keyboard drop on another category moves the card and keeps focus on its grip", async ({
  page,
}) => {
  const where = await project(page.request, "Mine keys")
  const title = unique("Carry mine")
  const created = await task(page.request, where, title, { assignee: await me(page.request) })
  await page.goto(`/my-tasks?projectId=${where.id}`)

  const ref = `${where.slug}#${created.number}`
  const grip = page.getByRole("button", { name: `Drag ${ref}`, exact: true })
  await grip.focus()
  await page.keyboard.press("Space")
  const live = page.locator("[data-announcer]")
  await expect(live).toContainText(`${ref} is over To do`)
  await page.waitForTimeout(250)
  await page.keyboard.press("ArrowRight")
  await expect(live).toContainText(`${ref} is over In progress`)
  await page.keyboard.press("Space")
  await expect(live).toContainText(`Moved ${ref} to In progress.`)
  await expect(column(page, "In progress").getByRole("button", { name: title })).toBeVisible()
  await expect(page.getByRole("button", { name: `Drag ${ref}`, exact: true })).toBeFocused()
})

test("a drop on a category the card's project lacks is refused, by mouse and by keyboard", async ({
  page,
}) => {
  const where = await project(page.request, "Mine no progress")
  await send(page.request, `/api/columns/${where.columns.get("In progress")}/delete`, {
    moveTasksTo: null,
  })
  const title = unique("Stays put")
  const created = await task(page.request, where, title, { assignee: await me(page.request) })
  await page.goto(`/my-tasks?projectId=${where.id}`)
  const ref = `${where.slug}#${created.number}`
  const refusal = `${ref} stays where it is: its project has no In progress column.`

  const grip = page.getByRole("button", { name: `Drag ${ref}`, exact: true })
  await grip.focus()
  await page.keyboard.press("Space")
  await page.waitForTimeout(250)
  await page.keyboard.press("ArrowRight")
  await page.keyboard.press("Space")
  const notices = page.getByRole("region", { name: "Notifications" })
  await expect(notices.getByText(refusal).first()).toBeVisible()
  await expect(column(page, "To do").getByRole("button", { name: title })).toBeVisible()

  const from = await column(page, "To do").getByRole("button", { name: title }).boundingBox()
  const to = await column(page, "In progress").boundingBox()
  if (from === null || to === null) throw new Error("columns are not laid out")
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
  await page.mouse.down()
  await page.mouse.move(to.x + to.width / 2, to.y + 120, { steps: 25 })
  await page.mouse.up()
  await expect(notices.getByText(refusal).first()).toBeVisible()
  await page.reload()
  await expect(column(page, "To do").getByRole("button", { name: title })).toBeVisible()
})

test("a card opens in the side panel, and closing it returns focus to the card", async ({
  page,
}) => {
  const where = await project(page.request, "Mine panel")
  const title = unique("Open me")
  const created = await task(page.request, where, title, { assignee: await me(page.request) })
  await page.goto(`/my-tasks?projectId=${where.id}`)
  await card(page, title).click()
  await expect(page).toHaveURL(new RegExp(`task=${created.id}`))
  const panel = page.getByRole("dialog", { name: new RegExp(`${title}`) })
  await expect(panel).toBeVisible()
  await expect(panel.getByRole("link", { name: "Open as page" })).toHaveAttribute(
    "href",
    `/p/${where.slug}/t/${created.number}`,
  )
  await page.keyboard.press("Escape")
  await expect(panel).toBeHidden()
  await expect(card(page, title)).toBeFocused()
})

test("someone else's change patches the card, moves it, and takes it out once it no longer matches", async ({
  page,
  browser,
}) => {
  const where = await project(page.request, "Mine live")
  const title = unique("Live mine")
  const created = await task(page.request, where, title, {
    assignee: await me(page.request),
    priority: "high",
  })
  const someone = await anotherMember(page, browser)
  try {
    await page.goto(`/my-tasks?projectId=${where.id}&priority=high`)
    await expect(column(page, "To do").getByRole("button", { name: title })).toBeVisible()

    const renamed = `${title} renamed`
    await api(someone.page.request, "PATCH", `/api/tasks/${created.id}`, { title: renamed })
    await expect(column(page, "To do").getByRole("button", { name: renamed })).toBeVisible()

    await api(someone.page.request, "POST", `/api/tasks/${created.id}/move`, {
      columnId: where.columns.get("In progress"),
    })
    await expect(column(page, "In progress").getByRole("button", { name: renamed })).toBeVisible()

    await api(someone.page.request, "PATCH", `/api/tasks/${created.id}`, { priority: "low" })
    await expect(card(page, renamed)).toHaveCount(0)
  } finally {
    await someone.context.close()
  }
})

test("at phone width the board and the list fit, and the list still opens a task", async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 800 })
  const where = await project(page.request, "Mine phone")
  const title = unique("Small screen")
  await task(page.request, where, title, { assignee: await me(page.request) })
  await page.goto(`/my-tasks?projectId=${where.id}`)
  await expect(card(page, title)).toBeVisible()
  const overflow = () => page.evaluate(() => document.documentElement.scrollWidth)
  expect(await overflow()).toBeLessThanOrEqual(375)

  await page.goto(`/my-tasks?projectId=${where.id}&layout=list`)
  const table = page.getByRole("table", { name: "My tasks", exact: true })
  await expect(table.getByRole("button", { name: title, exact: true })).toBeVisible()
  expect(await overflow()).toBeLessThanOrEqual(375)
  await table.getByRole("button", { name: title, exact: true }).click()
  await expect(page.getByRole("dialog", { name: new RegExp(title) })).toBeVisible()
})
