import { expect, test } from "@playwright/test"
import { anotherMember, api, paragraph, randomProjectKey, unique } from "./helpers.ts"

interface ProjectDetail {
  readonly id: string
  readonly key: string
}

test("a card dragged to another column stays there after reload", async ({ page }) => {
  const key = randomProjectKey()
  await api<ProjectDetail>(page.request, "POST", "/api/projects", {
    key,
    name: unique("Board project"),
  })
  await page.goto(`/p/${key}/board`)

  const title = unique("Drag me")
  const todo = page.getByRole("region", { name: "To do", exact: true })
  const inProgress = page.getByRole("region", { name: "In progress", exact: true })

  await page.getByRole("textbox", { name: "Add a task to To do", exact: true }).fill(title)
  await page.getByRole("textbox", { name: "Add a task to To do", exact: true }).press("Enter")

  const card = todo.getByRole("button", { name: title, exact: true })
  await expect(card).toBeVisible()

  // The whole card drags, once the pointer moves past a few pixels.
  const from = await card.boundingBox()
  const to = await inProgress.boundingBox()
  if (from === null || to === null) throw new Error("board columns are not laid out")
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
  await page.mouse.down()
  await page.mouse.move(to.x + to.width / 2, to.y + 120, { steps: 25 })
  await page.mouse.up()

  await expect(inProgress.getByRole("button", { name: title, exact: true })).toBeVisible()
  await expect(todo.getByRole("button", { name: title, exact: true })).toHaveCount(0)

  await page.reload()
  await expect(
    page.getByRole("region", { name: "In progress", exact: true }).getByRole("button", {
      name: title,
      exact: true,
    }),
  ).toBeVisible()
})

test("every way to start a new task creates it", async ({ page }) => {
  const key = randomProjectKey()
  const name = unique("Create paths")
  await api<ProjectDetail>(page.request, "POST", "/api/projects", { key, name })
  const todo = page.getByRole("region", { name: "To do", exact: true })

  /** Fills the New task dialog (its first column), then expects the card and the dialog gone. */
  const createInDialog = async (title: string) => {
    const dialog = page.getByRole("dialog", { name: "New task", exact: true })
    await dialog.getByLabel("Task title", { exact: true }).fill(title)
    await dialog.getByLabel("Task title", { exact: true }).press("Enter")
    await expect(dialog).toBeHidden()
    await expect(page.getByRole("button", { name: title, exact: true })).toBeVisible()
  }

  // The board's own button.
  await page.goto(`/p/${key}/board`)
  await page.getByRole("button", { name: "New task", exact: true }).click()
  await createInDialog(unique("From the board button"))

  // A `?new=task` link.
  await page.goto(`/p/${key}/board?new=task`)
  await createInDialog(unique("From a link"))

  // The command palette, from inside the project.
  await page.keyboard.press("ControlOrMeta+k")
  await page.getByRole("option", { name: "Create task", exact: true }).click()
  await createInDialog(unique("From the palette"))

  // Quick add in the column.
  await page.goto(`/p/${key}/board`)
  const quick = unique("From quick add")
  await page.getByRole("textbox", { name: "Add a task to To do", exact: true }).fill(quick)
  await page.getByRole("textbox", { name: "Add a task to To do", exact: true }).press("Enter")
  await expect(todo.getByRole("button", { name: quick, exact: true })).toBeVisible()
})

test("the New project dialog creates the project", async ({ page }) => {
  const key = randomProjectKey()
  const projectName = unique("Dialog project")
  await page.goto("/projects?new=1")
  const projectDialog = page.getByRole("dialog", { name: "New project", exact: true })
  await projectDialog.getByLabel("Key", { exact: true }).fill(key)
  await projectDialog.getByLabel("Name", { exact: true }).fill(projectName)
  await projectDialog.getByRole("button", { name: "Create project", exact: true }).click()
  await expect(projectDialog).toBeHidden()
  await page.goto(`/p/${key}/board`)
  await expect(page.getByRole("region", { name: "To do", exact: true })).toBeVisible()
})

test("a keyboard drag announces the column the card lands in and keeps focus on its grip", async ({
  page,
}) => {
  const key = randomProjectKey()
  await api<ProjectDetail>(page.request, "POST", "/api/projects", {
    key,
    name: unique("Keyboard drag"),
  })
  await page.goto(`/p/${key}/board`)
  const title = unique("Carry me")
  const add = page.getByRole("textbox", { name: "Add a task to To do", exact: true })
  await add.fill(title)
  await add.press("Enter")
  const todo = page.getByRole("region", { name: "To do", exact: true })
  const card = todo
    .getByRole("listitem")
    .filter({ has: page.getByRole("button", { name: title, exact: true }) })
  const grip = card.getByRole("button", { name: /^Drag [A-Z]+-\d+$/ })
  const gripName = (await grip.getAttribute("aria-label")) ?? ""
  const taskKey = gripName.replace("Drag ", "")

  await grip.focus()
  await page.keyboard.press("Space")
  const live = page.locator("[data-announcer]")
  await expect(live).toContainText(`${taskKey} is over To do, position`)
  // The drag listens for arrow keys a moment after the lift.
  await page.waitForTimeout(250)
  await page.keyboard.press("ArrowRight")
  await expect(live).toContainText(`${taskKey} is over In progress, position 1 of 1.`)
  // Every press is one step, back included, and each says where the card is.
  await page.keyboard.press("ArrowLeft")
  await expect(live).toContainText(`${taskKey} is over To do, position`)
  await page.keyboard.press("ArrowRight")
  await expect(live).toContainText(`${taskKey} is over In progress, position 1 of 1.`)
  await page.keyboard.press("Space")
  await expect(live).toContainText(`${taskKey} was dropped in In progress.`)

  const inProgress = page.getByRole("region", { name: "In progress", exact: true })
  await expect(inProgress.getByRole("button", { name: title, exact: true })).toBeVisible()
  await expect(page.getByRole("button", { name: gripName, exact: true })).toBeFocused()
})

test("a comment link opens the task at that comment, on its page and in the side panel", async ({
  page,
}) => {
  const key = randomProjectKey()
  const project = await api<ProjectDetail>(page.request, "POST", "/api/projects", {
    key,
    name: unique("Comment links"),
  })
  await page.goto(`/p/${key}/board`)
  const add = page.getByRole("textbox", { name: "Add a task to To do", exact: true })
  await add.fill(unique("Discussed"))
  await add.press("Enter")
  await expect(
    page.getByRole("region", { name: "To do", exact: true }).getByRole("listitem"),
  ).toHaveCount(1)
  const task = await api<{ readonly id: string }>(
    page.request,
    "GET",
    `/api/projects/${project.id}/tasks/by-number/1`,
  )
  let target = ""
  for (let index = 0; index < 8; index++) {
    const comment = await api<{ readonly id: string }>(
      page.request,
      "POST",
      `/api/tasks/${task.id}/comments`,
      { body: paragraph(`Point ${index}. `.repeat(30)) },
    )
    if (index === 1) target = comment.id
  }

  await page.goto(`/p/${key}/t/1?comment=${target}`)
  const onPage = page.locator(`#comment-${target}`)
  await expect(onPage).toBeFocused()
  await expect(onPage).toHaveAttribute("data-highlighted", "")
  await expect(onPage).toBeInViewport()

  await page.goto(`/p/${key}/board?task=1&comment=${target}`)
  const inPanel = page.getByRole("dialog").locator(`#comment-${target}`)
  await expect(inPanel).toBeFocused()
  await expect(inPanel).toBeInViewport()
})

test("a missing task says so at once, and a key in any case leads to the project", async ({
  page,
}) => {
  const key = randomProjectKey()
  await api<ProjectDetail>(page.request, "POST", "/api/projects", { key, name: unique("Keys") })
  const missing: string[] = []
  page.on("request", (request) => {
    if (request.url().includes("/tasks/by-number/999")) missing.push(request.url())
  })
  await page.goto(`/p/${key}/t/999`)
  // Without retries the answer comes in well under the first retry's delay. A second view
  // of the task mounting may ask once more; a retrying client asks four times.
  await expect(page.getByText("Task not found.")).toBeVisible({ timeout: 3_000 })
  expect(missing.length).toBeLessThanOrEqual(2)

  await page.goto(`/p/${key.toLowerCase()}/board`)
  await expect(page).toHaveURL(new RegExp(`/p/${key}/board$`))
  await page.goto(`/p/${key}`)
  await expect(page).toHaveURL(new RegExp(`/p/${key}/board$`))
})

test("the cards are one tab stop: arrows move between cards and columns, Tab reaches a card's controls", async ({
  page,
}) => {
  const key = randomProjectKey()
  await api<ProjectDetail>(page.request, "POST", "/api/projects", {
    key,
    name: unique("Board keys"),
  })
  await page.goto(`/p/${key}/board`)
  const todo = page.getByRole("region", { name: "To do", exact: true })
  const inProgress = page.getByRole("region", { name: "In progress", exact: true })
  const first = unique("Key one")
  const second = unique("Key two")
  const add = page.getByRole("textbox", { name: "Add a task to To do", exact: true })
  for (const title of [first, second]) {
    await add.fill(title)
    await add.press("Enter")
    await expect(todo.getByRole("button", { name: title, exact: true })).toBeVisible()
  }
  const elsewhere = unique("Key three")
  const addThere = page.getByRole("textbox", { name: "Add a task to In progress", exact: true })
  await addThere.fill(elsewhere)
  await addThere.press("Enter")
  const third = inProgress.getByRole("button", { name: elsewhere, exact: true })
  await expect(third).toBeVisible()

  // Only one card title and its own controls are in the tab order.
  const cards = page.getByRole("main").getByRole("listitem")
  await expect(cards.locator('[data-card-title][tabindex="0"]')).toHaveCount(1)
  await expect(cards.locator('[data-grip][tabindex="0"]')).toHaveCount(1)

  const one = todo.getByRole("button", { name: first, exact: true })
  const two = todo.getByRole("button", { name: second, exact: true })
  await one.focus()
  await page.keyboard.press("ArrowDown")
  await expect(two).toBeFocused()
  await page.keyboard.press("ArrowRight")
  await expect(third).toBeFocused()
  // Left lands on the card at the same place in the column before: the first one.
  await page.keyboard.press("ArrowLeft")
  await expect(one).toBeFocused()
  await page.keyboard.press("End")
  await expect(two).toBeFocused()
  await page.keyboard.press("Home")
  await expect(one).toBeFocused()

  // `c` goes to the column's quick add; Escape comes back to the card.
  await page.keyboard.press("c")
  await expect(add).toBeFocused()
  await page.keyboard.type("half typed")
  await page.keyboard.press("Escape")
  await expect(one).toBeFocused()
  await expect(add).toHaveValue("")

  // Tab goes from the focused card to its own grip and menu, then leaves the cards. The select
  // box joins them only while a selection is being made.
  await page.keyboard.press("Tab")
  await expect(page.locator(":focus")).toHaveAttribute("aria-label", /^Drag [A-Z]+-\d+$/)
  await page.keyboard.press("Tab")
  await expect(page.locator(":focus")).toHaveAttribute("aria-label", /^Actions for [A-Z]+-\d+$/)
  await page.keyboard.press("Tab")
  await expect(page.locator(":focus")).not.toHaveAttribute("data-card-title", "")

  // Collapsing a column from its menu leaves focus on the folded column; expanding it brings
  // focus back to the column's menu.
  await todo.getByRole("button", { name: "To do options", exact: true }).click()
  await page.getByRole("menuitem", { name: "Collapse", exact: true }).click()
  await expect(page.getByRole("button", { name: "Expand To do", exact: true })).toBeFocused()
  await page.keyboard.press("Enter")
  await expect(todo.getByRole("button", { name: "To do options", exact: true })).toBeFocused()
})

test("a card dropped in the middle of an empty column lands in it", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1200 })
  const key = randomProjectKey()
  await api<ProjectDetail>(page.request, "POST", "/api/projects", { key, name: unique("Far drop") })
  await page.goto(`/p/${key}/board`)
  const add = page.getByRole("textbox", { name: "Add a task to To do", exact: true })
  const title = unique("Carry me far")
  // Cards beside the empty column, whose corners are nearer to the drop than the column's own.
  for (const name of [title, ...Array.from({ length: 11 }, (_, i) => unique(`Other ${i}`))]) {
    await add.fill(name)
    await add.press("Enter")
    await expect(page.getByRole("button", { name, exact: true })).toBeVisible()
  }
  const target = page.getByRole("region", { name: "In progress", exact: true })
  const from = await page.getByRole("button", { name: title, exact: true }).boundingBox()
  const to = await target.boundingBox()
  if (from === null || to === null) throw new Error("nothing to drag")
  await page.mouse.move(from.x + 20, from.y + from.height / 2)
  await page.mouse.down()
  await page.mouse.move(from.x + 60, from.y + from.height / 2 + 10, { steps: 5 })
  await page.mouse.move(to.x + 24, to.y + to.height / 2, { steps: 15 })
  await page.mouse.up()
  await expect(target.getByRole("button", { name: title, exact: true })).toBeVisible()
  await page.reload()
  await expect(target.getByRole("button", { name: title, exact: true })).toBeVisible()
})

interface Created {
  readonly key: string
  readonly projectId: string
  readonly boardId: string
  readonly columns: ReadonlyMap<string, string>
}

/** A project with its board and the board's columns by name. */
const projectWithBoard = async (
  request: Parameters<typeof api>[0],
  label: string,
  extra: Record<string, unknown> = {},
): Promise<Created> => {
  const key = randomProjectKey()
  const project = await api<ProjectDetail>(request, "POST", "/api/projects", {
    key,
    name: unique(label),
    ...extra,
  })
  const [board] = await api<ReadonlyArray<{ readonly id: string }>>(
    request,
    "GET",
    `/api/projects/${project.id}/boards`,
  )
  const view = await api<{ columns: ReadonlyArray<{ id: string; name: string }> }>(
    request,
    "GET",
    `/api/boards/${board!.id}/view`,
  )
  return {
    key,
    projectId: project.id,
    boardId: board!.id,
    columns: new Map(view.columns.map((column) => [column.name, column.id])),
  }
}

test("a board of 2,000 tasks opens at once and draws only the cards on screen", async ({
  page,
}) => {
  test.setTimeout(300_000)
  const board = await projectWithBoard(page.request, "Big board")
  for (let start = 0; start < 2000; start += 25) {
    await Promise.all(
      Array.from({ length: 25 }, (_, index) =>
        api(page.request, "POST", `/api/boards/${board.boardId}/tasks`, {
          title: `Bulk task ${start + index}`,
        }),
      ),
    )
  }
  const started = Date.now()
  await page.goto(`/p/${board.key}/board`)
  const backlog = page.getByRole("region", { name: "Backlog", exact: true })
  await expect(backlog.getByRole("listitem").first()).toBeVisible()
  expect(Date.now() - started).toBeLessThan(5_000)
  await expect(page.getByText("2,000 tasks", { exact: true })).toBeVisible()
  // Virtualised: a screenful of cards, not two thousand.
  expect(await page.locator("[data-card-title]").count()).toBeLessThan(80)

  // The column keeps up with scrolling: the next cards are drawn as it moves.
  const first = await backlog.locator("[data-card-title]").first().textContent()
  await backlog.locator("[data-card-title]").first().hover()
  for (let turn = 0; turn < 10; turn++) await page.mouse.wheel(0, 2_000)
  await expect(backlog.locator("[data-card-title]").first()).not.toHaveText(first ?? "")
  expect(await page.locator("[data-card-title]").count()).toBeLessThan(80)
})

test("someone else's move during a keyboard drag shows at once, and the drag still lands", async ({
  page,
  browser,
}) => {
  const board = await projectWithBoard(page.request, "Live moves")
  const mine = unique("Carried")
  const theirs = unique("Moved by them")
  await api(page.request, "POST", `/api/boards/${board.boardId}/tasks`, { title: mine })
  const other = await api<{ readonly id: string }>(
    page.request,
    "POST",
    `/api/boards/${board.boardId}/tasks`,
    { title: theirs },
  )
  const someone = await anotherMember(page, browser)
  try {
    await page.goto(`/p/${board.key}/board`)
    const card = page
      .getByRole("listitem")
      .filter({ has: page.getByRole("button", { name: mine, exact: true }) })
    const grip = card.getByRole("button", { name: /^Drag [A-Z]+-\d+$/ })
    const taskKey = ((await grip.getAttribute("aria-label")) ?? "").replace("Drag ", "")
    await grip.focus()
    await page.keyboard.press("Space")
    const live = page.locator("[data-announcer]")
    await expect(live).toContainText(`${taskKey} is over Backlog, position`)
    await page.waitForTimeout(250)
    await page.keyboard.press("ArrowRight")
    await expect(live).toContainText(`${taskKey} is over To do`)

    // While the card is held, another person moves another card.
    await api(someone.page.request, "POST", `/api/tasks/${other.id}/move`, {
      columnId: board.columns.get("In progress"),
      afterTaskId: null,
    })
    const inProgress = page.getByRole("region", { name: "In progress", exact: true })
    await expect(inProgress.getByRole("button", { name: theirs, exact: true })).toBeVisible()

    await page.keyboard.press("Space")
    await expect(live).toContainText(`${taskKey} was dropped in To do.`)
    await page.reload()
    await expect(
      page
        .getByRole("region", { name: "To do", exact: true })
        .getByRole("button", { name: mine, exact: true }),
    ).toBeVisible()
  } finally {
    await someone.context.close()
  }
})

test("offline, the board says so and offers no changes until the connection is back", async ({
  page,
  context,
}) => {
  const board = await projectWithBoard(page.request, "Offline board")
  await api(page.request, "POST", `/api/boards/${board.boardId}/tasks`, { title: unique("Kept") })
  await page.goto(`/p/${board.key}/board`)
  const add = page.getByRole("textbox", { name: "Add a task to To do", exact: true })
  await expect(add).toBeVisible()

  await context.setOffline(true)
  await expect(page.getByText(/You are offline/).first()).toBeVisible()
  await expect(add).toHaveCount(0)
  await expect(page.getByRole("button", { name: /^Drag / })).toHaveCount(0)
  await expect(page.locator("[data-card-title]")).toHaveCount(1)

  await context.setOffline(false)
  await expect(page.getByText("Back online").first()).toBeVisible()
  await expect(add).toBeVisible()
})

test("a member who may only view the board reads it and cannot change it", async ({
  page,
  browser,
}) => {
  const board = await projectWithBoard(page.request, "Read only", { memberRole: "viewer" })
  await api(page.request, "POST", `/api/boards/${board.boardId}/tasks`, { title: unique("Look") })
  const someone = await anotherMember(page, browser)
  try {
    const viewer = someone.page
    await viewer.goto(`/p/${board.key}/board`)
    await expect(viewer.getByText(/You can view this board/)).toBeVisible()
    await expect(viewer.locator("[data-card-title]")).toHaveCount(1)
    await expect(viewer.getByRole("textbox", { name: /^Add a task to / })).toHaveCount(0)
    await expect(viewer.getByRole("button", { name: "New task", exact: true })).toHaveCount(0)
    await expect(viewer.getByRole("button", { name: /^Drag / })).toHaveCount(0)
  } finally {
    await someone.context.close()
  }
})

test("an archived project's board can be read but not changed", async ({ page }) => {
  const board = await projectWithBoard(page.request, "Archived")
  await api(page.request, "POST", `/api/boards/${board.boardId}/tasks`, { title: unique("Old") })
  await api(page.request, "POST", `/api/projects/${board.projectId}/archive`, {})
  await page.goto(`/p/${board.key}/board`)
  await expect(page.getByText("This project is archived", { exact: true })).toBeVisible()
  await expect(page.locator("[data-card-title]")).toHaveCount(1)
  await expect(page.getByRole("textbox", { name: /^Add a task to / })).toHaveCount(0)
  await expect(page.getByRole("button", { name: /^Drag / })).toHaveCount(0)
})
