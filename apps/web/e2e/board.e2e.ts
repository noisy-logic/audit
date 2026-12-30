import { expect, test, type Locator, type Page, type Route } from "@playwright/test"
import { anotherMember, api, OWNER, BASE_URL, openBoard, paragraph, unique } from "./helpers.ts"

interface ProjectDetail {
  readonly id: string
  readonly slug: string
}

test("a card dragged to another column stays there after reload", async ({ page }) => {
  const { slug } = await api<ProjectDetail>(page.request, "POST", "/api/projects", {
    name: unique("Board project"),
  })
  await page.goto(`/p/${slug}/board`)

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

/**
 * Elements from `from` up to (not including) the first that matches `stop` whose content is wider
 * than they are, past the 2 px a card's focus ring reaches beyond it.
 */
const wider = (from: Locator, stop: string) =>
  from.evaluate((element, selector) => {
    const found: Array<string> = []
    for (
      let node: HTMLElement | null = element as HTMLElement;
      node !== null && !node.matches(selector);
      node = node.parentElement
    ) {
      if (node.scrollWidth > node.clientWidth + 2)
        found.push(`${node.tagName} ${node.scrollWidth}/${node.clientWidth}`)
    }
    return found
  }, stop)

test("a title of one long word wraps inside its card, its drag copy and its toast", async ({
  page,
}) => {
  const board = await projectWithBoard(page.request, "Long word")
  await page.goto(`/p/${board.slug}/board`)
  // A pasted address: one word far wider than a column.
  const word = `https://example.test/${"a1b2c3d4e5f6".repeat(6)}`
  const title = `${word} ${Date.now().toString(36)}`
  const field = page.getByRole("textbox", { name: "Add a task to To do", exact: true })
  await field.fill(title)
  await field.press("Enter")

  const todo = page.getByRole("region", { name: "To do", exact: true })
  const card = todo.getByRole("button", { name: title, exact: true })
  await expect(card).toBeVisible()
  const article = card.locator("xpath=ancestor::article[1]")
  // Nothing between the card and its column is wider than its box: no sideways scroll, no cut text.
  expect(await wider(article.locator(".."), "section")).toEqual([])
  const column = await todo.boundingBox()
  const box = await article.boundingBox()
  if (column === null || box === null) throw new Error("the column is not laid out")
  expect(box.x + box.width).toBeLessThanOrEqual(column.x + column.width)
  expect(await card.locator("span").evaluate((text) => text.scrollWidth <= text.clientWidth)).toBe(
    true,
  )

  // The copy that follows the pointer keeps the card's width.
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width / 2 + 30, box.y + box.height / 2 + 30, { steps: 8 })
  const copy = page.locator("body > [data-dragging] article")
  await expect(copy).toBeVisible()
  // Its layout width: the copy is tilted, so its box on screen is a little wider.
  expect(
    Math.abs((await copy.evaluate((element) => (element as HTMLElement).offsetWidth)) - box.width),
  ).toBeLessThanOrEqual(1)
  await page.keyboard.press("Escape")
  await page.mouse.up()

  // Added where the search hides it, the task is confirmed by a toast that repeats its title.
  await createTask(page.request, board, unique("Out of the search"))
  const hidden = page.getByRole("button", { name: /^Out of the search/ })
  await expect(hidden).toBeVisible()
  await page.getByPlaceholder("Search tasks").fill(word)
  await expect(hidden).toHaveCount(0)
  const other = `https://example.org/${"f6e5d4c3b2a1".repeat(6)}`
  await field.focus()
  await page.keyboard.insertText(other)
  await page.keyboard.press("Enter")
  const toast = page
    .getByRole("region", { name: /^Notifications/ })
    .getByRole("status")
    .filter({ hasText: other })
  await expect(toast).toBeVisible()
  expect(await wider(toast.getByText(other), "[role=status]")).toEqual([])
})

test("every way to start a new task creates it", async ({ page }) => {
  const name = unique("Create paths")
  const { slug } = await api<ProjectDetail>(page.request, "POST", "/api/projects", { name })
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
  await page.goto(`/p/${slug}/board`)
  await page.getByRole("button", { name: "New task", exact: true }).click()
  await createInDialog(unique("From the board button"))

  // A `?new=task` link.
  await page.goto(`/p/${slug}/board?new=task`)
  await createInDialog(unique("From a link"))

  // The command palette, from inside the project.
  await page.keyboard.press("ControlOrMeta+k")
  await page.getByRole("option", { name: "Create task", exact: true }).click()
  await createInDialog(unique("From the palette"))

  // Quick add in the column.
  await page.goto(`/p/${slug}/board`)
  const quick = unique("From quick add")
  await page.getByRole("textbox", { name: "Add a task to To do", exact: true }).fill(quick)
  await page.getByRole("textbox", { name: "Add a task to To do", exact: true }).press("Enter")
  await expect(todo.getByRole("button", { name: quick, exact: true })).toBeVisible()
})

test("the New project dialog shows the address its name gives and creates the project there", async ({
  page,
}) => {
  const projectName = unique("Dialog project")
  const slug = projectName.toLowerCase().replaceAll(" ", "-")
  await page.goto("/projects?new=1")
  const projectDialog = page.getByRole("dialog", { name: "New project", exact: true })
  await projectDialog.getByLabel("Name", { exact: true }).fill(projectName)
  // The address is isolated in its sentence (U+2068 … U+2069), so a right-to-left one stays whole.
  await expect(projectDialog).toContainText(`/p/\u2068${slug}\u2069`)
  await projectDialog.getByRole("button", { name: "Create project", exact: true }).click()
  await expect(projectDialog).toBeHidden()
  await expect(page).toHaveURL(new RegExp(`/p/${slug}/board$`))
  await expect(page.getByRole("region", { name: "To do", exact: true })).toBeVisible()
})

test("a keyboard drag announces the column the card lands in and keeps focus on its grip", async ({
  page,
}) => {
  const { slug } = await api<ProjectDetail>(page.request, "POST", "/api/projects", {
    name: unique("Keyboard drag"),
  })
  await openBoard(page, slug)
  const title = unique("Carry me")
  const add = page.getByRole("textbox", { name: "Add a task to To do", exact: true })
  await add.fill(title)
  await add.press("Enter")
  const todo = page.getByRole("region", { name: "To do", exact: true })
  const card = todo
    .getByRole("listitem")
    .filter({ has: page.getByRole("button", { name: title, exact: true }) })
  const grip = card.getByRole("button", { name: /^Drag #\d+$/ })
  const gripName = (await grip.getAttribute("aria-label")) ?? ""
  const taskName = gripName.replace("Drag ", "")

  await grip.focus()
  await page.keyboard.press("Space")
  const live = page.locator("[data-announcer]")
  await expect(live).toContainText(`${taskName} is over To do, position`)
  // The drag listens for arrow keys a moment after the lift.
  await page.waitForTimeout(250)
  await page.keyboard.press("ArrowRight")
  await expect(live).toContainText(`${taskName} is over In progress, position 1 of 1.`)
  // Every press is one step, back included, and each says where the card is.
  await page.keyboard.press("ArrowLeft")
  await expect(live).toContainText(`${taskName} is over To do, position`)
  await page.keyboard.press("ArrowRight")
  await expect(live).toContainText(`${taskName} is over In progress, position 1 of 1.`)
  await page.keyboard.press("Space")
  await expect(live).toContainText(`${taskName} was dropped in In progress.`)

  const inProgress = page.getByRole("region", { name: "In progress", exact: true })
  await expect(inProgress.getByRole("button", { name: title, exact: true })).toBeVisible()
  await expect(page.getByRole("button", { name: gripName, exact: true })).toBeFocused()
})

test("a comment link opens the task at that comment, on its page and in the side panel", async ({
  page,
}) => {
  const project = await api<ProjectDetail>(page.request, "POST", "/api/projects", {
    name: unique("Comment links"),
  })
  await page.goto(`/p/${project.slug}/board`)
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

  await page.goto(`/p/${project.slug}/t/1?comment=${target}`)
  const onPage = page.locator(`#comment-${target}`)
  await expect(onPage).toBeFocused()
  await expect(onPage).toHaveAttribute("data-highlighted", "")
  await expect(onPage).toBeInViewport()

  await page.goto(`/p/${project.slug}/board?task=1&comment=${target}`)
  const inPanel = page.getByRole("dialog").locator(`#comment-${target}`)
  await expect(inPanel).toBeFocused()
  await expect(inPanel).toBeInViewport()
})

test("a missing task says so at once, and a name in any case leads to the project", async ({
  page,
}) => {
  const { slug } = await api<ProjectDetail>(page.request, "POST", "/api/projects", {
    name: unique("Keys"),
  })
  const missing: string[] = []
  page.on("request", (request) => {
    if (request.url().includes("/tasks/by-number/999")) missing.push(request.url())
  })
  await page.goto(`/p/${slug}/t/999`)
  // Without retries the answer comes in well under the first retry's delay. A second view
  // of the task mounting may ask once more; a retrying client asks four times.
  await expect(page.getByRole("heading", { name: "Not found", exact: true })).toBeVisible({
    timeout: 3_000,
  })
  expect(missing.length).toBeLessThanOrEqual(2)

  await page.goto(`/p/${slug.toUpperCase()}/board`)
  await expect(page).toHaveURL(new RegExp(`/p/${slug}/board$`))
  await page.goto(`/p/${slug}`)
  await expect(page).toHaveURL(new RegExp(`/p/${slug}/board$`))
})

test("titles entered faster than they are saved are all added, in order", async ({ page }) => {
  const board = await projectWithBoard(page.request, "Quick list")
  await page.route(`**/api/boards/${board.boardId}/tasks`, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 400))
    await route.continue()
  })
  await page.goto(`/p/${board.slug}/board`)
  const todo = page.getByRole("region", { name: "To do", exact: true })
  const add = page.getByRole("textbox", { name: "Add a task to To do", exact: true })
  await add.focus()
  const titles = ["Milk", "Bread", "Eggs"].map((name) => unique(name))
  for (const title of titles) {
    await page.keyboard.type(title)
    await page.keyboard.press("Enter")
  }
  await expect(todo.locator("[data-card-title]")).toHaveText(titles)
  await expect(add).toHaveValue("")
  await expect(add).toBeFocused()
})

test("the cards are one tab stop: arrows move between cards and columns, Tab reaches a card's controls", async ({
  page,
}) => {
  const { slug } = await api<ProjectDetail>(page.request, "POST", "/api/projects", {
    name: unique("Board keys"),
  })
  await openBoard(page, slug)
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
  await expect(page.locator(":focus")).toHaveAttribute("aria-label", /^Drag #\d+$/)
  await page.keyboard.press("Tab")
  await expect(page.locator(":focus")).toHaveAttribute("aria-label", /^Actions for #\d+$/)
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
  const { slug } = await api<ProjectDetail>(page.request, "POST", "/api/projects", {
    name: unique("Far drop"),
  })
  await page.goto(`/p/${slug}/board`)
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
  readonly slug: string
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
  const project = await api<ProjectDetail>(request, "POST", "/api/projects", {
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
    slug: project.slug,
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
  await page.goto(`/p/${board.slug}/board`)
  const backlog = page.getByRole("region", { name: "Backlog", exact: true })
  await expect(backlog.getByRole("listitem").first()).toBeVisible()
  expect(Date.now() - started).toBeLessThan(5_000)
  await expect(page.getByText("2,000 tasks", { exact: true })).toBeVisible()
  // Virtualised: a screenful of cards, not two thousand.
  expect(await page.locator("[data-card-title]").count()).toBeLessThan(80)

  // The column keeps up with scrolling: the next cards are drawn as it moves (the first card,
  // the board's tab stop, stays drawn too).
  const second = await backlog.locator("[data-card-title]").nth(1).textContent()
  await backlog.locator("[data-card-title]").first().hover()
  for (let turn = 0; turn < 10; turn++) await page.mouse.wheel(0, 2_000)
  await expect(backlog.locator("[data-card-title]").nth(1)).not.toHaveText(second ?? "")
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
    await page.goto(`/p/${board.slug}/board`)
    const card = page
      .getByRole("listitem")
      .filter({ has: page.getByRole("button", { name: mine, exact: true }) })
    const grip = card.getByRole("button", { name: /^Drag #\d+$/ })
    const taskName = ((await grip.getAttribute("aria-label")) ?? "").replace("Drag ", "")
    await grip.focus()
    await page.keyboard.press("Space")
    const live = page.locator("[data-announcer]")
    await expect(live).toContainText(`${taskName} is over Backlog, position`)
    await page.waitForTimeout(250)
    await page.keyboard.press("ArrowRight")
    await expect(live).toContainText(`${taskName} is over To do`)

    // While the card is held, another person moves another card.
    await api(someone.page.request, "POST", `/api/tasks/${other.id}/move`, {
      columnId: board.columns.get("In progress"),
      afterTaskId: null,
    })
    const inProgress = page.getByRole("region", { name: "In progress", exact: true })
    await expect(inProgress.getByRole("button", { name: theirs, exact: true })).toBeVisible()

    await page.keyboard.press("Space")
    await expect(live).toContainText(`${taskName} was dropped in To do.`)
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

test("offline, the board says so and sends no changes until the connection is back", async ({
  page,
  context,
}) => {
  const board = await projectWithBoard(page.request, "Offline board")
  await api(page.request, "POST", `/api/boards/${board.boardId}/tasks`, { title: unique("Kept") })
  await page.goto(`/p/${board.slug}/board`)
  const add = page.getByRole("textbox", { name: "Add a task to To do", exact: true })
  await expect(add).toBeVisible()

  await context.setOffline(true)
  await expect(page.getByText(/You are offline/).first()).toBeVisible()
  // The field stays and keeps what is typed; Enter adds nothing until the connection is back.
  await add.fill("Typed offline")
  await add.press("Enter")
  await expect(add).toHaveValue("Typed offline")
  await expect(add).toBeFocused()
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
    await viewer.goto(`/p/${board.slug}/board`)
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
  await page.goto(`/p/${board.slug}/board`)
  await expect(page.getByText("This project is archived", { exact: true })).toBeVisible()
  await expect(page.locator("[data-card-title]")).toHaveCount(1)
  await expect(page.getByRole("textbox", { name: /^Add a task to / })).toHaveCount(0)
  await expect(page.getByRole("button", { name: /^Drag / })).toHaveCount(0)
})

/** Creates a task through the API in the board's first column, or in `columnId`. */
const createTask = (
  request: Parameters<typeof api>[0],
  board: Created,
  title: string,
  columnId?: string,
) =>
  api<{ readonly id: string; readonly number: number; readonly ref: string }>(
    request,
    "POST",
    `/api/boards/${board.boardId}/tasks`,
    columnId === undefined ? { title } : { title, columnId },
  )

/** The slug `unique(name)` gives: what the server makes of a name in plain lowercase words. */
const slugOf = (name: string) => name.toLowerCase().replaceAll(" ", "-")

test("a renamed project's old address leads to the new one, and an open board follows the rename", async ({
  page,
}) => {
  const board = await projectWithBoard(page.request, "Before rename")
  await createTask(page.request, board, unique("Stays put"))
  await page.goto(`/p/${board.slug}/board`)
  const crumbs = page.getByRole("navigation", { name: "Breadcrumb", exact: true })
  await expect(page.locator("[data-card-title]")).toHaveCount(1)

  const name = unique("After rename")
  await api(page.request, "PATCH", `/api/projects/${board.projectId}`, { name })
  // The page moves to the new address in place, without a reload, and names the project anew.
  await expect(page).toHaveURL(new RegExp(`/p/${slugOf(name)}/board$`))
  await expect(crumbs).toContainText(name)
  await expect(page.locator("[data-card-title]")).toHaveCount(1)

  // A link to the old address, in the address bar too, leads to the new one.
  await page.goto(`/p/${board.slug}/t/1`)
  await expect(page).toHaveURL(new RegExp(`/p/${slugOf(name)}/t/1$`))
})

test("a task on a board shared alone opens by its id, its project named only as private", async ({
  page,
  browser,
}) => {
  const board = await projectWithBoard(page.request, "Secret plans", { visibility: "restricted" })
  const title = unique("Shared task")
  const task = await createTask(page.request, board, title)
  const someone = await anotherMember(page, browser)
  try {
    const me = await api<{ userId: string }>(someone.context.request, "GET", "/api/me")
    // The grant answers no content.
    const granted = await page.request.post(`/api/boards/${board.boardId}/access`, {
      data: { principalType: "user", principalId: me.userId, role: "viewer" },
      headers: { origin: BASE_URL },
    })
    expect(granted.ok()).toBe(true)
    const reader = someone.page
    await reader.goto(`/t/${task.id}`)
    await expect(reader.getByRole("textbox", { name: "Title", exact: true })).toHaveValue(title)
    const crumbs = reader.getByRole("navigation", { name: "Breadcrumb", exact: true })
    await expect(crumbs).toContainText("Private project")
    await expect(crumbs).toContainText(`#${task.number}`)
    await expect(reader.locator("body")).not.toContainText(board.slug)
    await expect(reader).toHaveTitle(new RegExp(`^#${task.number} ${title}`))
  } finally {
    await someone.context.close()
  }

  // Someone who may see the project goes on to the task's address under it.
  await page.goto(`/t/${task.id}`)
  await expect(page).toHaveURL(new RegExp(`/p/${board.slug}/t/${task.number}$`))
})

test("assignees are picked from the keyboard, and someone who cannot see the task is told why", async ({
  page,
  browser,
}) => {
  const board = await projectWithBoard(page.request, "Assign keys", { visibility: "restricted" })
  const task = await createTask(page.request, board, unique("Assign me"))
  // A member of the workspace, not of this restricted project.
  const someone = await anotherMember(page, browser)
  await someone.context.close()
  await page.goto(`/p/${board.slug}/board?task=${task.number}`)
  const panel = page.getByRole("dialog", { name: new RegExp(`^#${task.number}\\b`) })
  const field = panel.getByRole("button", { name: /^Assignees/ })
  const find = page.getByRole("combobox", { name: "Find a person", exact: true })

  // Typing leaves one person; Enter assigns them and the field keeps the focus.
  await field.click()
  await expect(find).toBeFocused()
  await page.keyboard.type(OWNER.name.slice(0, 4))
  await page.keyboard.press("Enter")
  const me = page.getByRole("option", { name: `${OWNER.name} (you)`, exact: true })
  await expect(me).toHaveAttribute("aria-selected", "true")
  await expect(find).toBeFocused()
  await page.keyboard.press("Escape")
  await page.keyboard.press("Escape")
  await expect(field).toHaveAccessibleName(`Assignees ${OWNER.name}`)

  // Arrows move through the list; Enter on someone who cannot see the task says why.
  await field.click()
  await page.keyboard.type(someone.name)
  await page.keyboard.press("ArrowDown")
  await page.keyboard.press("ArrowUp")
  await expect(find).toHaveAttribute(
    "aria-activedescendant",
    (await page.getByRole("option", { name: someone.name, exact: true }).getAttribute("id"))!,
  )
  await page.keyboard.press("Enter")
  await expect(page.getByText(/that person cannot see this task/)).toBeVisible()
  await expect(page.getByRole("option", { name: someone.name, exact: true })).toHaveAttribute(
    "aria-selected",
    "false",
  )
})

test("two projects of one name are told apart by their address, also when deleting", async ({
  page,
}) => {
  const name = unique("Twin")
  const first = await api<ProjectDetail>(page.request, "POST", "/api/projects", { name })
  const second = await api<ProjectDetail>(page.request, "POST", "/api/projects", { name })
  expect(second.slug).not.toBe(first.slug)

  await page.goto("/projects")
  const table = page.getByRole("table", { name: "Projects", exact: true })
  for (const slug of [first.slug, second.slug]) {
    await expect(table.getByRole("cell", { name: `${name} /p/${slug}`, exact: true })).toHaveCount(
      1,
    )
  }
  // Pinned, both are in the sidebar however many projects there are; each shows its address.
  const sidebar = page.getByRole("navigation", { name: "Workspace", exact: true })
  for (const slug of [first.slug, second.slug]) {
    await page
      .getByRole("button", { name: `More actions: ${name} /p/${slug}`, exact: true })
      .click()
    await page.getByRole("menuitem", { name: "Pin to the sidebar", exact: true }).click()
  }
  for (const slug of [first.slug, second.slug]) {
    await expect(
      sidebar.getByRole("link", { name: `${name} /p/${slug}`, exact: true }),
    ).toBeVisible()
  }
  // The palette too.
  await page.locator("body").press("ControlOrMeta+k")
  await page.getByRole("combobox", { name: "Search or run a command" }).fill(name)
  await expect(
    page.getByRole("option", { name: new RegExp(`/p/${second.slug}\\b`) }).first(),
  ).toBeVisible()
  await page.keyboard.press("Escape")

  // Deleting one says which: its address, and how many open tasks go with it.
  await page
    .getByRole("button", { name: `More actions: ${name} /p/${second.slug}`, exact: true })
    .click()
  await page.getByRole("menuitem", { name: "Delete", exact: true }).click()
  const confirm = page.getByRole("alertdialog")
  await expect(confirm).toContainText(`/p/${second.slug} · 0 open tasks`)
})

test("a project's address and a slash in the palette offer the project itself first", async ({
  page,
}) => {
  const board = await projectWithBoard(page.request, "Slash first")
  await createTask(page.request, board, unique("Slash task"))
  await page.goto("/projects")
  await expect(page.getByRole("navigation", { name: "Workspace", exact: true })).toBeVisible()
  await page.locator("body").press("ControlOrMeta+k")
  await page.getByRole("combobox", { name: "Search or run a command" }).fill(`${board.slug}/`)
  const options = page.getByRole("option")
  // Its tasks follow once the search answers; the project stays on top and is what Enter opens.
  await expect(options.nth(1)).toBeVisible()
  await expect(options.first()).toHaveAttribute("aria-selected", "true")
  await expect(options.first()).toContainText("Project")
  await page.keyboard.press("Enter")
  await expect(page).toHaveURL(new RegExp(`/p/${board.slug}/board$`))
})

test("the palette finds a task by its ref, and by its number inside its project", async ({
  page,
}) => {
  const board = await projectWithBoard(page.request, "Palette refs")
  const title = unique("Found by ref")
  const task = await createTask(page.request, board, title)
  const search = page.getByRole("combobox", { name: "Search or run a command" })
  const found = page.getByRole("option", { name: new RegExp(title) })

  await page.goto("/projects")
  await expect(page.getByRole("navigation", { name: "Workspace", exact: true })).toBeVisible()
  await page.locator("body").press("ControlOrMeta+k")
  await search.fill(task.ref)
  await expect(found).toBeVisible()
  // Its place is named as people know it, not by the project's address.
  await expect(found).toContainText(`#${task.number} · Palette refs`)
  await page.keyboard.press("Escape")

  await page.goto(`/p/${board.slug}/board`)
  await expect(page.locator("[data-card-title]")).toHaveCount(1)
  // On its board the card names the task by its number alone.
  await expect(
    page.getByRole("button", { name: `Actions for #${task.number}`, exact: true }),
  ).toBeVisible()
  await page.locator("body").press("ControlOrMeta+k")
  await search.fill(`#${task.number}`)
  await expect(found).toBeVisible()
  await found.click()
  await expect(page).toHaveURL(new RegExp(`/p/${board.slug}/t/${task.number}$`))
})
test("a title being typed survives changes from elsewhere, and a new title from elsewhere is offered", async ({
  page,
  browser,
}) => {
  const board = await projectWithBoard(page.request, "Drafts")
  const task = await createTask(page.request, board, unique("Original"))
  const someone = await anotherMember(page, browser)
  try {
    await page.goto(`/p/${board.slug}/board?task=${task.number}`)
    const panel = page.getByRole("dialog", { name: new RegExp(`^#${task.number}\\b`) })
    const title = panel.getByRole("textbox", { name: "Title", exact: true })
    await title.click()
    await page.keyboard.press("End")
    await page.keyboard.type(" with my words")
    const draft = (await title.inputValue()).trim()

    // Another person changes something else: the task refetches, the draft stays.
    await api(someone.page.request, "PATCH", `/api/tasks/${task.id}`, { priority: "high" })
    await expect(panel.getByText("High", { exact: true })).toBeVisible()
    await expect(title).toHaveValue(draft)
    await expect(title).toBeFocused()

    // They change the title itself: the draft stays and their title is offered.
    const theirs = unique("Their title")
    await api(someone.page.request, "PATCH", `/api/tasks/${task.id}`, { title: theirs })
    await expect(panel.getByRole("status").filter({ hasText: theirs })).toBeVisible()
    await expect(title).toHaveValue(draft)

    // Enter saves the draft and stays in the field.
    await page.keyboard.press("Enter")
    await expect(title).toBeFocused()
    await expect(panel.getByRole("status").filter({ hasText: theirs })).toHaveCount(0)
    await page.reload()
    await expect(
      page.getByRole("dialog").getByRole("textbox", { name: "Title", exact: true }),
    ).toHaveValue(draft)
  } finally {
    await someone.context.close()
  }
})

test("a title the server refuses stays in the field with the reason, and Enter sends it again", async ({
  page,
}) => {
  const board = await projectWithBoard(page.request, "Failed save")
  const task = await createTask(page.request, board, unique("Before"))
  await page.goto(`/p/${board.slug}/board?task=${task.number}`)
  const panel = page.getByRole("dialog", { name: new RegExp(`^#${task.number}\\b`) })
  const title = panel.getByRole("textbox", { name: "Title", exact: true })
  await expect(title).toBeVisible()

  // The server fails every change to the task for now.
  const failing = `**/api/tasks/${task.id}`
  await page.route(failing, (route) =>
    route.request().method() === "PATCH"
      ? route.fulfill({ status: 500, contentType: "application/json", body: "{}" })
      : route.fallback(),
  )
  const typed = unique("Typed and kept")
  await title.fill(typed)
  await title.press("Enter")
  await expect(panel.getByRole("alert").filter({ hasText: "What you typed is kept" })).toBeVisible()
  await expect(title).toHaveValue(typed)
  await expect(title).toHaveAttribute("aria-invalid", "true")
  await expect(title).toBeFocused()

  // The server takes it again: Enter saves the same text, and the reason goes.
  await page.unroute(failing)
  await title.press("Enter")
  await expect(panel.getByRole("alert").filter({ hasText: "What you typed is kept" })).toHaveCount(
    0,
  )
  await expect
    .poll(
      async () =>
        (await api<{ title: string }>(page.request, "GET", `/api/tasks/${task.id}`)).title,
    )
    .toBe(typed)
})

test("a title that cannot be saved when the panel closes is offered again, not lost", async ({
  page,
}) => {
  const board = await projectWithBoard(page.request, "Closed unsaved")
  const task = await createTask(page.request, board, unique("Before close"))
  await page.goto(`/p/${board.slug}/board?task=${task.number}`)
  const panel = page.getByRole("dialog", { name: new RegExp(`^#${task.number}\\b`) })
  const title = panel.getByRole("textbox", { name: "Title", exact: true })
  await expect(title).toBeVisible()
  const failing = `**/api/tasks/${task.id}`
  await page.route(failing, (route) =>
    route.request().method() === "PATCH"
      ? route.fulfill({ status: 500, contentType: "application/json", body: "{}" })
      : route.fallback(),
  )
  const typed = unique("Typed then closed")
  await title.fill(typed)
  await panel.getByRole("button", { name: "Close", exact: true }).click()
  await expect(panel).toHaveCount(0)

  const kept = page
    .getByRole("region", { name: "Notifications" })
    .getByRole("status")
    .filter({ hasText: typed })
  await expect(kept).toContainText("Title not saved")
  // Still offered after the usual few seconds of a notice.
  await page.waitForTimeout(6_000)
  await expect(kept).toBeVisible()
  await page.unroute(failing)
  await kept.getByRole("button", { name: "Try again", exact: true }).click()
  await expect
    .poll(
      async () =>
        (await api<{ title: string }>(page.request, "GET", `/api/tasks/${task.id}`)).title,
    )
    .toBe(typed)
  await expect(kept).toHaveCount(0)
})

test("someone taken out of a project while typing a title is told the project is gone, not the task", async ({
  page,
  browser,
}) => {
  const board = await projectWithBoard(page.request, "Closed to members")
  const task = await createTask(page.request, board, unique("Shared for now"))
  const someone = await anotherMember(page, browser)
  try {
    const theirs = someone.page
    await theirs.goto(`/p/${board.slug}/board?task=${task.number}`)
    const title = theirs.getByRole("textbox", { name: "Title", exact: true })
    await title.click()
    await theirs.keyboard.press("End")
    const typed = `${await title.inputValue()} and mine`
    await theirs.keyboard.type(" and mine")
    // The owner closes the project to everyone not added to it.
    await api(page.request, "POST", `/api/projects/${board.projectId}/restricted`, {
      restricted: true,
    })
    await theirs.keyboard.press("Enter")
    await expect(theirs.getByRole("heading", { name: "Project not found" })).toBeVisible()
    await expect(theirs.getByText("press Enter to try again")).toHaveCount(0)
    await expect(theirs.getByText("This task was deleted.", { exact: true })).toHaveCount(0)
    // What was typed is not lost without a word.
    await expect(
      theirs.getByRole("region", { name: "Notifications" }).getByText(typed, { exact: false }),
    ).toBeVisible()
  } finally {
    await someone.context.close()
  }
})

test("a task deleted by someone else says so in the panel and on its page, with no field left to edit", async ({
  page,
  browser,
}) => {
  const board = await projectWithBoard(page.request, "Deleted elsewhere")
  const someone = await anotherMember(page, browser)
  try {
    // Theirs to delete: they created both.
    const inPanel = await createTask(someone.page.request, board, unique("Gone from the panel"))
    const onPage = await createTask(someone.page.request, board, unique("Gone from the page"))
    const remove = async (id: string) => {
      const response = await someone.page.request.post(`/api/tasks/${id}/delete`, {
        data: {},
        headers: { origin: BASE_URL },
      })
      expect(response.ok()).toBe(true)
    }

    await page.goto(`/p/${board.slug}/board?task=${inPanel.number}`)
    const panel = page.getByRole("dialog", { name: new RegExp(`^#${inPanel.number}\\b`) })
    await expect(panel.getByRole("textbox", { name: "Title", exact: true })).toBeVisible()
    await remove(inPanel.id)
    await expect(panel.getByText("This task was deleted.", { exact: true })).toBeVisible()
    await expect(panel.getByRole("textbox")).toHaveCount(0)
    await expect(panel.getByRole("link", { name: "Back to the board", exact: true })).toBeVisible()

    await page.goto(`/p/${board.slug}/t/${onPage.number}`)
    await expect(page.getByRole("textbox", { name: "Title", exact: true })).toBeVisible()
    await remove(onPage.id)
    await expect(page.getByText("This task was deleted.", { exact: true })).toBeVisible()
    await expect(page.getByRole("textbox", { name: "Title", exact: true })).toHaveCount(0)
    await page.getByRole("link", { name: "Back to the board", exact: true }).click()
    await expect(page).toHaveURL(new RegExp(`/p/${board.slug}/board`))
  } finally {
    await someone.context.close()
  }
})

test("a title half typed when someone else deletes the task stays readable and copyable, and nothing goes blank", async ({
  page,
  browser,
}) => {
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"])
  const errors: Array<string> = []
  page.on("pageerror", (error) => errors.push(error.message))
  const board = await projectWithBoard(page.request, "Deleted while typing")
  const someone = await anotherMember(page, browser)
  try {
    for (const where of ["panel", "page"] as const) {
      const task = await createTask(someone.page.request, board, unique(`Typed ${where}`))
      await page.goto(
        where === "panel"
          ? `/p/${board.slug}/board?task=${task.number}`
          : `/p/${board.slug}/t/${task.number}`,
      )
      const title = page.getByRole("textbox", { name: "Title", exact: true })
      await title.click()
      await page.keyboard.press("End")
      await page.keyboard.type(" and my half typed words")
      const typed = (await title.inputValue()).trim()

      const response = await someone.page.request.post(`/api/tasks/${task.id}/delete`, {
        data: {},
        headers: { origin: BASE_URL },
      })
      expect(response.ok()).toBe(true)
      const notice = page.getByRole("alert").filter({ hasText: "This task was deleted." })
      await expect(notice).toBeVisible({ timeout: 15_000 })
      await expect(title).toHaveCount(0)
      await expect(notice.getByText(typed, { exact: true })).toBeVisible()
      await notice.getByRole("button", { name: "Copy what you typed", exact: true }).click()
      await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(typed)

      // Keys and time change nothing: the notice and the page around it stay.
      await page.keyboard.press("Enter")
      await page.waitForTimeout(1_500)
      await expect(notice.getByText(typed, { exact: true })).toBeVisible()
      await expect(page.getByRole("navigation", { name: "Breadcrumb" })).toBeVisible()
      if (where === "panel") {
        await page.keyboard.press("Escape")
        await expect(page).toHaveURL(new RegExp(`/p/${board.slug}/board$`))
      }
    }
    expect(errors).toEqual([])
  } finally {
    await someone.context.close()
  }
})

test("a title saved after an unnoticed delete gets the deleted notice with the title, never a blank", async ({
  page,
  browser,
}) => {
  const errors: Array<string> = []
  page.on("pageerror", (error) => errors.push(error.message))
  const board = await projectWithBoard(page.request, "Saved after delete")
  const someone = await anotherMember(page, browser)
  try {
    const task = await createTask(someone.page.request, board, unique("Unnoticed"))
    await page.goto(`/p/${board.slug}/board?task=${task.number}`)
    const title = page.getByRole("textbox", { name: "Title", exact: true })
    await expect(title).toBeVisible()
    // The page does not learn of the delete until it saves: the task still answers as it was.
    const before = await (await page.request.get(`/api/tasks/${task.id}`)).text()
    const stale = `**/api/tasks/${task.id}`
    await page.route(stale, (route) =>
      route.request().method() === "GET"
        ? route.fulfill({ status: 200, contentType: "application/json", body: before })
        : route.fallback(),
    )
    const response = await someone.page.request.post(`/api/tasks/${task.id}/delete`, {
      data: {},
      headers: { origin: BASE_URL },
    })
    expect(response.ok()).toBe(true)
    const typed = unique("Saved too late")
    await title.fill(typed)
    await page.unroute(stale)
    // On the page: the title is gone when the news of the delete came first.
    await page.keyboard.press("Enter")

    const notice = page.getByRole("alert").filter({ hasText: "This task was deleted." })
    await expect(notice).toBeVisible()
    await expect(notice.getByText(typed, { exact: true })).toBeVisible()
    await page.waitForTimeout(1_500)
    await expect(notice.getByText(typed, { exact: true })).toBeVisible()
    await expect(page.getByRole("navigation", { name: "Breadcrumb" })).toBeVisible()
    await page.keyboard.press("Escape")
    await expect(page).toHaveURL(new RegExp(`/p/${board.slug}/board$`))
    expect(errors).toEqual([])
  } finally {
    await someone.context.close()
  }
})

test("a tag and a link search are typed in full, in the panel and on the task page, and run no shortcut", async ({
  page,
}) => {
  const board = await projectWithBoard(page.request, "Typed tags")
  const task = await createTask(page.request, board, unique("Tagged"))
  await createTask(page.request, board, unique("Linkable"))
  // Suggestions that take a moment, as on a real network: the field must not wait for them.
  const slowly = async (route: Route) => {
    await Bun.sleep(400)
    await route.fallback()
  }
  await page.route("**/api/tags/suggest**", slowly)
  await page.route("**/api/projects/*/tasks**", slowly)
  const tagsOf = async () =>
    (await api<{ tags: ReadonlyArray<string> }>(page.request, "GET", `/api/tasks/${task.id}`)).tags

  for (const [where, address] of [
    ["panel", `/p/${board.slug}/board?task=${task.number}`],
    ["page", `/p/${board.slug}/t/${task.number}`],
  ] as const) {
    await page.goto(address)
    const tag = `zgpn${where}`
    const field = page.getByRole("combobox", { name: "Tags", exact: true })
    await field.click()
    // `g p` goes to Projects and `n` starts a new task when they reach the page.
    await page.keyboard.type(tag, { delay: 60 })
    await expect(field).toBeFocused()
    await expect(field).toHaveValue(tag)
    await page.keyboard.press("Enter")
    await expect(page.getByText(`#${tag}`, { exact: true })).toBeVisible()
    await expect(page).toHaveURL((url) => url.href.endsWith(address))
    await expect(page.getByRole("dialog", { name: "New task", exact: true })).toHaveCount(0)
    await expect.poll(tagsOf).toContain(tag)

    await page.getByRole("button", { name: "Link a task", exact: true }).click()
    const find = page.getByRole("searchbox", { name: /^Find a task by title/ })
    await find.click()
    await page.keyboard.type("gplinkable", { delay: 60 })
    await expect(find).toBeFocused()
    await expect(find).toHaveValue("gplinkable")
    await expect(page).toHaveURL((url) => url.href.endsWith(address))
    await page.keyboard.press("Escape")
  }
})

test("a title typed and not yet saved is saved when the page reloads or the browser goes back", async ({
  page,
}) => {
  const board = await projectWithBoard(page.request, "Leave with a draft")
  const task = await createTask(page.request, board, unique("Start"))
  const saved = () =>
    expect.poll(
      async () =>
        (await api<{ title: string }>(page.request, "GET", `/api/tasks/${task.id}`)).title,
    )
  const title = page.getByRole("dialog").getByRole("textbox", { name: "Title", exact: true })

  // Reload with the draft in the field, no Enter and no blur. A read still on its way is cancelled
  // by the reload, before the draft goes: that is no sign of being offline.
  await page.route("**/api/entities/*/backlinks", () => {})
  await page.goto(`/p/${board.slug}/board?task=${task.number}`)
  const beforeReload = unique("Typed before the reload")
  await title.fill(beforeReload)
  await page.reload()
  await saved().toBe(beforeReload)
  await expect(title).toHaveValue(beforeReload)

  // The browser's Back closes the panel; the draft goes with it to the server.
  await page.goto(`/p/${board.slug}/board`)
  await page.goto(`/p/${board.slug}/board?task=${task.number}`)
  const beforeBack = unique("Typed before Back")
  await title.fill(beforeBack)
  await page.goBack()
  await expect(page.getByRole("dialog")).toHaveCount(0)
  await saved().toBe(beforeBack)
  await expect(page.locator("[data-card-title]").filter({ hasText: beforeBack })).toBeVisible()

  // The same on the task's own page.
  await page.goto(`/p/${board.slug}/t/${task.number}`)
  // The tab names the task by its ref and title.
  await expect(page).toHaveTitle(new RegExp(`#${task.number}: ${beforeBack} · `))
  const onPage = page.getByRole("textbox", { name: "Title", exact: true })
  const typedOnPage = unique("Typed on the page")
  await onPage.fill(typedOnPage)
  await page.goBack()
  await saved().toBe(typedOnPage)
})

test("moving selected cards says where they went and keeps focus on the first of them", async ({
  page,
}) => {
  const board = await projectWithBoard(page.request, "Bulk move")
  const one = await createTask(page.request, board, unique("Bulk one"))
  const two = await createTask(page.request, board, unique("Bulk two"))
  await openBoard(page, board.slug)
  const first = page.locator(`[data-task-id="${one.id}"] [data-card-title]`)
  await first.focus()
  await page.keyboard.press("x")
  await page.locator(`[data-task-id="${two.id}"] [data-card-title]`).focus()
  await page.keyboard.press("x")
  const bar = page.getByRole("toolbar", { name: "Selected tasks" })
  // The toolbar's buttons are reached with the arrows, the far end wrapping, and Home and End.
  const moveTo = bar.getByRole("button", { name: "Move to", exact: true })
  await moveTo.focus()
  await page.keyboard.press("ArrowRight")
  await expect(bar.getByRole("button", { name: "Assign", exact: true })).toBeFocused()
  await page.keyboard.press("End")
  await expect(bar.getByRole("button", { name: "Clear the selection" })).toBeFocused()
  await page.keyboard.press("ArrowRight")
  await expect(moveTo).toBeFocused()
  await page.keyboard.press("ArrowLeft")
  await expect(bar.getByRole("button", { name: "Clear the selection" })).toBeFocused()
  await page.keyboard.press("Home")
  await expect(moveTo).toBeFocused()
  await moveTo.click()
  await page.getByRole("menuitem", { name: "In progress", exact: true }).click()

  await expect(page.locator("[data-announcer]")).toContainText("Moved 2 tasks to In progress.")
  const inProgress = page.getByRole("region", { name: "In progress", exact: true })
  await expect(inProgress.locator(`[data-task-id="${one.id}"] [data-card-title]`)).toBeFocused()
})

test("when someone else moves the card you are on, focus stays in the column and the move is said", async ({
  page,
  browser,
}) => {
  const board = await projectWithBoard(page.request, "Moved away")
  const gone = await createTask(page.request, board, unique("Leaving"))
  const next = await createTask(page.request, board, unique("Staying"))
  const someone = await anotherMember(page, browser)
  try {
    await openBoard(page, board.slug)
    await page.locator(`[data-task-id="${gone.id}"] [data-card-title]`).focus()
    await api(someone.page.request, "POST", `/api/tasks/${gone.id}/move`, {
      columnId: board.columns.get("Done"),
      afterTaskId: null,
    })
    await expect(page.locator("[data-announcer]")).toContainText(`#${gone.number} moved to Done.`)
    await expect(page.locator(`[data-task-id="${next.id}"] [data-card-title]`)).toBeFocused()
  } finally {
    await someone.context.close()
  }
})

test("New task starts in its title, and refuses an empty title or a due date that is not one", async ({
  page,
}) => {
  const board = await projectWithBoard(page.request, "New task focus")
  await page.goto(`/p/${board.slug}/board?new=task`)
  const dialog = page.getByRole("dialog", { name: "New task", exact: true })
  const title = dialog.getByLabel("Task title", { exact: true })
  await expect(title).toBeFocused()

  await dialog.getByRole("button", { name: "Create task", exact: true }).click()
  await expect(title).toBeFocused()
  await expect(dialog.getByText("Give the task a title.", { exact: true })).toBeVisible()

  const name = unique("Dated")
  await title.fill(name)
  const due = dialog.getByLabel("Due date", { exact: true })
  await due.fill("someday soon")
  await due.press("Tab")
  await dialog.getByRole("button", { name: "Create task", exact: true }).click()
  await expect(due).toBeFocused()
  await expect(dialog).toBeVisible()
  await expect(page.getByRole("button", { name, exact: true })).toHaveCount(0)
})

test("while New task saves, its buttons keep their width and place", async ({ page }) => {
  const board = await projectWithBoard(page.request, "Slow create")
  await page.goto(`/p/${board.slug}/board?new=task`)
  const dialog = page.getByRole("dialog", { name: "New task", exact: true })
  await dialog.getByLabel("Task title", { exact: true }).fill(unique("Slow"))
  const create = dialog.getByRole("button", { name: "Create task" })
  const cancel = dialog.getByRole("button", { name: "Cancel", exact: true })
  // The layout's own numbers: the dialog's way in and the press scale what is drawn for a moment.
  const layout = async () => ({
    create: await create.evaluate((button: HTMLElement) => [button.offsetLeft, button.offsetWidth]),
    cancel: await cancel.evaluate((button: HTMLElement) => [button.offsetLeft, button.offsetWidth]),
  })
  const before = await layout()
  await page.route("**/api/**", async (route) => {
    if (route.request().method() === "POST")
      await new Promise((resolve) => setTimeout(resolve, 1_500))
    await route.continue()
  })
  await create.click()
  await expect(create).toHaveAttribute("aria-busy", "true")
  expect(await layout()).toEqual(before)
  expect(await create.evaluate((element) => getComputedStyle(element).opacity)).toBe("1")
  await expect(dialog).toBeHidden()
})

test("the card menu moves a card up, down, to the top and to the bottom of its column", async ({
  page,
}) => {
  const board = await projectWithBoard(page.request, "Reorder")
  const tasks = []
  for (const label of ["First", "Second", "Third"])
    tasks.push(await createTask(page.request, board, unique(label)))
  await openBoard(page, board.slug)
  const backlog = page.getByRole("region", { name: "Backlog", exact: true })
  const order = () =>
    backlog
      .locator("[data-task-id]")
      .evaluateAll((cards) => cards.map((card) => (card as HTMLElement).dataset["taskId"]))
  const last = tasks[2]!
  const moveBy = async (item: string) => {
    await backlog.getByRole("button", { name: `Actions for #${last.number}`, exact: true }).click()
    await page.getByRole("menuitem", { name: "Position", exact: true }).click()
    await page.getByRole("menuitem", { name: item, exact: true }).click()
  }
  await moveBy("Move to top")
  await expect.poll(order).toEqual([last.id, tasks[0]!.id, tasks[1]!.id])
  await expect(page.locator("[data-announcer]")).toContainText(
    `#${last.number} is now at position 1 of 3.`,
  )
  await moveBy("Move down")
  await expect.poll(order).toEqual([tasks[0]!.id, last.id, tasks[1]!.id])
  await moveBy("Move to bottom")
  await expect.poll(order).toEqual([tasks[0]!.id, tasks[1]!.id, last.id])
  await page.reload()
  await expect.poll(order).toEqual([tasks[0]!.id, tasks[1]!.id, last.id])
})

test("an open card sits whole beside the panel, the board shows whole columns, and closing scrolls back", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const board = await projectWithBoard(page.request, "Panel room")
  const names = [...board.columns.keys()]
  const lastColumn = names.at(-1)!
  const far = await createTask(
    page.request,
    board,
    unique("Far card"),
    board.columns.get(lastColumn),
  )
  for (const name of names.slice(0, -1))
    await createTask(page.request, board, unique(`In ${name}`), board.columns.get(name))
  await page.goto(`/p/${board.slug}/board`)
  const scroller = page.getByRole("region", { name: "Tasks by column", exact: true })
  const before = await scroller.evaluate((element) => element.scrollLeft)

  await page.locator(`[data-task-id="${far.id}"] [data-card-title]`).click()
  const panel = page.getByRole("dialog", { name: new RegExp(`^#${far.number}\\s?: Far card`) })
  await expect(panel).toBeVisible()
  // The card, whole, left of the panel; the first column shown starts at the board's edge.
  await expect
    .poll(async () => {
      const card = await page.locator(`[data-task-id="${far.id}"] article`).boundingBox()
      const side = await panel.boundingBox()
      return card !== null && side !== null && card.x + card.width <= side.x
    })
    .toBe(true)
  const cut = () =>
    scroller.evaluate((element) => {
      const area = element.getBoundingClientRect()
      const start = area.left + Number.parseFloat(getComputedStyle(element).paddingLeft)
      return [...element.querySelectorAll("[data-column-id]")].some((column) => {
        const box = column.getBoundingClientRect()
        return box.left < start - 1 && box.right > start + 1
      })
    })
  // Once the board has finished moving.
  await expect.poll(cut).toBe(false)

  const position = () => scroller.evaluate((element) => element.scrollLeft)
  await page.keyboard.press("Escape")
  await expect(panel).toBeHidden()
  await expect.poll(position).toBe(before)

  // Closed while the board is still moving there, and opened again while it is moving back, twice
  // in a row: the place it goes back to is still the one the person had it at.
  const title = page.locator(`[data-task-id="${far.id}"] [data-card-title]`)
  await title.click()
  for (let round = 0; round < 2; round++) {
    await expect.poll(position).toBeGreaterThan(before)
    await page.keyboard.press("Escape")
    await expect(panel).toBeHidden()
    await title.click()
    await expect(panel).toBeVisible()
  }
  await expect.poll(cut).toBe(false)
  await page.keyboard.press("Escape")
  await expect(panel).toBeHidden()
  await expect.poll(position).toBe(before)
})

test("closing the panel on a card in the last column moves the board back one way, without a jump", async ({
  page,
}) => {
  test.setTimeout(240_000)
  const board = await projectWithBoard(page.request, "Panel jump")
  const names = [...board.columns.keys()]
  const last = board.columns.get(names.at(-1)!)
  // One after another: the column keeps them in that order.
  const cards: Array<{ readonly id: string }> = []
  for (let index = 0; index < 3; index++)
    cards.push(await createTask(page.request, board, `Far ${index}`, last))
  for (const name of names.slice(0, -1))
    await createTask(page.request, board, unique(`In ${name}`), board.columns.get(name))
  const scroller = page.getByRole("region", { name: "Tasks by column", exact: true })
  /** Where the board is scrolled to, and where its first column is on the screen. */
  const place = () =>
    scroller.evaluate((element) => [
      element.scrollLeft,
      element.querySelector("[data-column-id]")!.getBoundingClientRect().left,
    ])
  /** Both of them in each frame for `ms` milliseconds. */
  const frames = (ms: number) =>
    scroller.evaluate((element, ms) => {
      const { promise, resolve } = Promise.withResolvers<ReadonlyArray<readonly [number, number]>>()
      const column = element.querySelector("[data-column-id]")!
      const seen: Array<readonly [number, number]> = []
      const start = performance.now()
      const frame = () => {
        seen.push([element.scrollLeft, column.getBoundingClientRect().left])
        if (performance.now() - start < ms) requestAnimationFrame(frame)
        else resolve(seen)
      }
      requestAnimationFrame(frame)
      return promise
    }, ms)
  const still = async () => {
    const first = await place()
    await page.waitForTimeout(150)
    return JSON.stringify(await place()) === JSON.stringify(first)
  }
  for (const width of [1440, 1280, 1024])
    for (const steps of [0, 2])
      for (const reduced of [false, true]) {
        const round = `${width} px, ${steps} steps${reduced ? ", reduced motion" : ""}`
        await page.emulateMedia({ reducedMotion: reduced ? "reduce" : "no-preference" })
        await page.setViewportSize({ width, height: 900 })
        await page.goto(`/p/${board.slug}/board`)
        await expect(page.locator(`[data-task-id="${cards[0]!.id}"]`)).toBeVisible()
        // Scrolled as far right as it goes, to the last columns.
        await scroller.evaluate((element) => element.scrollTo({ left: element.scrollWidth }))
        await expect.poll(still).toBe(true)
        const [, before] = await place()
        await page.locator(`[data-task-id="${cards[0]!.id}"] [data-card-title]`).click()
        const panel = page.getByRole("dialog", { name: /Far 0/ })
        await expect(panel).toBeVisible()
        for (let step = 1; step <= steps; step++) {
          await page.getByRole("dialog").focus()
          await page.keyboard.press("ArrowDown")
          await expect(page.getByRole("dialog", { name: new RegExp(`Far ${step}`) })).toBeVisible()
        }
        // From 1280 px the board makes room for the panel and brings the card beside it.
        if (width >= 1280)
          await expect
            .poll(async () => {
              const shown = await page
                .locator(`[data-task-id="${cards[steps]!.id}"] article`)
                .boundingBox()
              const side = await page.getByRole("dialog").boundingBox()
              return shown !== null && side !== null && shown.x + shown.width <= side.x
            })
            .toBe(true)
        await expect.poll(still).toBe(true)

        const [, open] = await place()
        const seen = frames(1500)
        await page.keyboard.press("Escape")
        const lefts = [open!, ...(await seen).map(([, left]) => left)]
        const final = lefts.at(-1)!
        const moves = lefts.slice(1).map((left, index) => left - lefts[index]!)
        const said = `${round}: ${before} then ${lefts.map(Math.round).join(" ")}`
        // One way only, and back to where the columns were before the panel opened.
        expect(moves.every((move) => move >= -1) || moves.every((move) => move <= 1), said).toBe(
          true,
        )
        expect(Math.abs(final - before!), said).toBeLessThanOrEqual(1)
        // No frame jumps: with reduced motion the board may go back at once, but only to its end.
        const jumps = moves.filter(
          (move, index) =>
            Math.abs(move) > 200 && !(reduced && Math.abs(lefts[index + 1]! - final) <= 1),
        )
        expect(jumps, said).toEqual([])
      }
})

test("closing the panel on a card at the column's end leaves the whole card in view", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const board = await projectWithBoard(page.request, "Column end")
  await Promise.all(
    Array.from({ length: 30 }, (_, index) => createTask(page.request, board, `Filler ${index}`)),
  )
  await openBoard(page, board.slug)
  const backlog = page.getByRole("region", { name: "Backlog", exact: true })
  // Off the column: it shows its "Add a task" line under the pointer, and else only with the focus.
  await page.mouse.move(0, 0)
  await backlog.locator("[data-card-title]").first().focus()
  for (let step = 0; step < 14; step += 1) await page.keyboard.press("ArrowDown")
  await page.keyboard.press("Enter")
  const panel = page.getByRole("dialog")
  await expect(panel).toBeVisible()
  await panel.focus()
  // Step by step, as the column scrolls each card just into view: the last one ends at its edge.
  const card = (index: number) => backlog.locator(`li[data-index="${index}"]`)
  for (const index of [15, 16, 17, 18, 19]) {
    await page.keyboard.press("ArrowDown")
    await expect(card(index).locator("article")).toBeInViewport({ ratio: 0.99 })
  }
  await page.keyboard.press("Escape")
  await expect(card(19).locator("[data-card-title]")).toBeFocused()
  // The column's "Add a task" line is back with the focus: it takes no part of the card.
  await expect(backlog.getByRole("textbox", { name: "Add a task to Backlog" })).toBeVisible()
  await expect(card(19).locator("article")).toBeInViewport({ ratio: 0.99 })
})

test("closing the panel of a task the search hides leaves the focus on the board", async ({
  page,
}) => {
  const board = await projectWithBoard(page.request, "Hidden task")
  await createTask(page.request, board, "Kept in view")
  const second = await createTask(page.request, board, "Taken away")
  const panel = page.getByRole("dialog")
  const kept = page.getByRole("button", { name: "Kept in view", exact: true })

  // Opened by its address: no card was pressed for it, and none stands for it.
  await page.goto(`/p/${board.slug}/board?text=Kept&task=${second.number}`)
  await expect(page.getByRole("dialog", { name: /Taken away/ })).toBeVisible()
  await expect(kept).toBeVisible()
  await panel.focus()
  await page.keyboard.press("Escape")
  await expect(panel).toBeHidden()
  await expect(kept).toBeFocused()

  // Gone to by Down, then taken off the board by a search: back to the search, used last.
  await page.goto(`/p/${board.slug}/board`)
  await kept.click()
  await expect(page.getByRole("dialog", { name: /Kept in view/ })).toBeVisible()
  await panel.focus()
  await page.keyboard.press("ArrowDown")
  await expect(page.getByRole("dialog", { name: /Taken away/ })).toBeVisible()
  const search = page.getByPlaceholder("Search tasks")
  await search.fill("Kept")
  await expect(page.getByRole("button", { name: "Taken away", exact: true })).toHaveCount(0)
  await panel.focus()
  await page.keyboard.press("Escape")
  await expect(panel).toBeHidden()
  await expect(search).toBeFocused()
})

test("a task added at the end of a long column comes into view", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const board = await projectWithBoard(page.request, "Long column")
  await Promise.all(
    Array.from({ length: 30 }, (_, index) => createTask(page.request, board, `Filler ${index}`)),
  )
  await openBoard(page, board.slug)
  // A column with cards shows its quick add under the pointer.
  await page.getByRole("region", { name: "Backlog", exact: true }).hover()
  const add = page.getByRole("textbox", { name: "Add a task to Backlog", exact: true })
  const title = unique("Just added")
  await add.fill(title)
  await add.press("Enter")
  await expect(page.getByRole("button", { name: title, exact: true })).toBeInViewport()
  await expect(add).toBeFocused()
})

test("on a phone, a strip of the columns says which one is shown and jumps to another", async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 812 })
  const board = await projectWithBoard(page.request, "Phone strip")
  await page.goto(`/p/${board.slug}/board`)
  const strip = page.getByRole("navigation", { name: "Columns", exact: true })
  const names = [...board.columns.keys()]
  await expect(strip.getByRole("button", { name: new RegExp(`^${names[0]}`) })).toHaveAttribute(
    "aria-current",
    "true",
  )
  const last = names.at(-1)!
  await strip.getByRole("button", { name: new RegExp(`^${last}`) }).click()
  await expect(page.getByRole("region", { name: last, exact: true })).toBeInViewport({ ratio: 0.9 })
  await expect(strip.getByRole("button", { name: new RegExp(`^${last}`) })).toHaveAttribute(
    "aria-current",
    "true",
  )
})

test("on a phone, a column picked in the strip with the keyboard takes the keyboard along", async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 812 })
  const board = await projectWithBoard(page.request, "Strip keys")
  const names = [...board.columns.keys()]
  const last = names.at(-1)!
  await createTask(page.request, board, unique("First"), board.columns.get(names[0]!))
  const done = await createTask(page.request, board, unique("Finished"), board.columns.get(last))
  await openBoard(page, board.slug)
  const strip = page.getByRole("navigation", { name: "Columns", exact: true })
  const card = page.locator(`[data-task-id="${done.id}"] [data-card-title]`)

  // A column with cards: its first card.
  await strip.getByRole("button", { name: new RegExp(`^${last}`) }).focus()
  await page.keyboard.press("Enter")
  await expect(card).toBeFocused()
  const region = page.getByRole("region", { name: last, exact: true })
  await expect(region).toBeInViewport({ ratio: 0.9 })
  // Tab goes on inside that card, and the board stays on its column.
  await page.keyboard.press("Tab")
  await expect(region.locator(":focus")).toHaveCount(1)
  await expect(region).toBeInViewport({ ratio: 0.9 })

  // An empty column: its "Add a task".
  const empty = names[1]!
  await strip.getByRole("button", { name: new RegExp(`^${empty}`) }).focus()
  await page.keyboard.press("Enter")
  await expect(
    page.getByRole("textbox", { name: `Add a task to ${empty}`, exact: true }),
  ).toBeFocused()
})

test("on a phone the top bar names the project and the strip the column, with its menu, once each", async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 812 })
  const board = await projectWithBoard(page.request, "Phone names")
  const first = [...board.columns.keys()][0]!
  await createTask(page.request, board, unique("On the phone"))
  await page.goto(`/p/${board.slug}/board`)
  const strip = page.getByRole("navigation", { name: "Columns", exact: true })
  await expect(strip.getByRole("button", { name: new RegExp(`^${first}`) })).toBeVisible()

  // Named once each: the page's heading and the column's are read, not shown (it, or a box
  // around it, is cut to a pixel).
  const shown = async (selector: string) =>
    page.locator(selector).evaluateAll((elements) =>
      elements
        .filter((element) => {
          for (let at: Element | null = element; at !== null; at = at.parentElement) {
            if (at.getBoundingClientRect().width <= 1) return false
          }
          return true
        })
        .map((element) => element.textContent),
    )
  expect(await shown("main h1")).toEqual([])
  expect(await shown("main h2")).toEqual([])
  await expect(page.getByRole("heading", { level: 2, name: first, exact: true })).toHaveCount(1)

  // The strip carries the column's menu.
  await page.getByRole("button", { name: `${first} options`, exact: true }).click()
  await expect(page.getByRole("menuitem", { name: "Rename…", exact: true })).toBeVisible()
  await page.keyboard.press("Escape")

  // No empty band: the search row, the strip and the first card follow one another closely.
  const gaps = await page.evaluate(() => {
    const search = document.querySelector("main [role=search]")!.getBoundingClientRect()
    const nav = document.querySelector("nav[aria-label=Columns]")!.getBoundingClientRect()
    const card = document.querySelector("[data-card-title]")!.getBoundingClientRect()
    return { toStrip: nav.top - search.bottom, toCard: card.top - nav.bottom }
  })
  expect(gaps.toStrip).toBeLessThanOrEqual(16)
  expect(gaps.toCard).toBeLessThanOrEqual(48)
})

test("at 200 and 400 % zoom the page scrolls, the header scrolls away and a column fills the view", async ({
  page,
}) => {
  const board = await projectWithBoard(page.request, "Zoomed")
  for (const index of [1, 2, 3, 4, 5, 6]) await createTask(page.request, board, `Zoomed ${index}`)
  // 1440 × 900 and 1280 × 1024 screens at 200 and 400 %.
  for (const [width, height] of [
    [720, 450],
    [320, 256],
    // 1440 × 900 at 400 %.
    [360, 225],
  ] as const) {
    await page.setViewportSize({ width, height })
    await page.goto(`/p/${board.slug}/board`)
    const column = page.getByRole("region", { name: [...board.columns.keys()][0], exact: true })
    await expect(column.locator("[data-card-title]").first()).toBeVisible()
    // A short window scrolls the whole page, bars and all (#page), not the main area alone.
    await page.locator("#page").evaluate((scroller) => scroller.scrollTo(0, scroller.scrollHeight))
    const layout = await page.evaluate(() => {
      const main = document.getElementById("page")!
      const view = main.getBoundingClientRect()
      const heading = document.querySelector("main h1")!.getBoundingClientRect()
      const first = document.querySelector("[data-column-id]")!.getBoundingClientRect()
      return {
        scrolls: main.scrollHeight > main.clientHeight,
        headingGone: heading.bottom <= view.top,
        // The column takes the view's height, less the board's own padding.
        columnShare: first.height / main.clientHeight,
      }
    })
    expect(layout.scrolls, `${width}×${height}`).toBe(true)
    expect(layout.headingGone, `${width}×${height}`).toBe(true)
    expect(layout.columnShare, `${width}×${height}`).toBeGreaterThan(0.9)

    // A card taken by the keyboard is whole in view, with nothing drawn over any part of it.
    const card = column.locator("li[data-row-for]").first()
    await card.locator("[data-card-title]").focus()
    const shown = await card.evaluate((row) => {
      const box = row.firstElementChild!.getBoundingClientRect()
      const view = document.getElementById("page")!.getBoundingClientRect()
      const inside = (x: number, y: number) => row.contains(document.elementFromPoint(x, y))
      return {
        height: box.height,
        within: box.top >= view.top - 0.5 && box.bottom <= view.bottom + 0.5,
        uncovered:
          inside(box.left + 4, box.top + 4) &&
          inside(box.right - 4, box.top + 4) &&
          inside(box.left + 4, box.bottom - 4) &&
          inside(box.right - 4, box.bottom - 4),
      }
    })
    expect(shown.height, `${width}×${height}`).toBeGreaterThan(40)
    expect(shown.within, `${width}×${height}`).toBe(true)
    expect(shown.uncovered, `${width}×${height}`).toBe(true)
  }
})

/** The ids of a column's cards in order, every page of it, as the server has them. */
const columnOrder = async (request: Parameters<typeof api>[0], board: Created, column: string) => {
  interface Page {
    readonly tasks: ReadonlyArray<{ readonly id: string }>
    readonly nextCursor: string | null
  }
  const columnId = board.columns.get(column)!
  const view = await api<{ columns: ReadonlyArray<Page & { readonly id: string }> }>(
    request,
    "GET",
    `/api/boards/${board.boardId}/view`,
  )
  const first = view.columns.find((candidate) => candidate.id === columnId)!
  const ids = first.tasks.map((task) => task.id)
  let cursor = first.nextCursor
  while (cursor !== null) {
    const page: Page = await api<Page>(
      request,
      "GET",
      `/api/boards/${board.boardId}/columns/${columnId}/tasks?cursor=${encodeURIComponent(cursor)}`,
    )
    ids.push(...page.tasks.map((task) => task.id))
    cursor = page.nextCursor
  }
  return ids
}

test("the card menu moves a card to the bottom of a column longer than what is loaded", async ({
  page,
}) => {
  test.setTimeout(120_000)
  const board = await projectWithBoard(page.request, "Long reorder")
  const tasks = []
  // One after another, so the column's order is the order they were made in.
  for (let index = 0; index < 52; index++)
    tasks.push(await createTask(page.request, board, `Row ${String(index).padStart(2, "0")}`))
  const first = tasks[0]!
  await page.goto(`/p/${board.slug}/board`)
  const backlog = page.getByRole("region", { name: "Backlog", exact: true })
  await backlog.getByRole("button", { name: `Actions for #${first.number}`, exact: true }).click()
  await page.getByRole("menuitem", { name: "Position", exact: true }).click()
  await page.getByRole("menuitem", { name: "Move to bottom", exact: true }).click()
  await expect(page.locator("[data-announcer]")).toContainText(
    `#${first.number} is now at position 52 of 52.`,
  )
  await expect
    .poll(async () => (await columnOrder(page.request, board, "Backlog")).at(-1))
    .toBe(first.id)
})

test("a column whose next cards were overtaken by another column's still loads the rest", async ({
  page,
}) => {
  test.setTimeout(180_000)
  await page.setViewportSize({ width: 1440, height: 900 })
  const board = await projectWithBoard(page.request, "Overtaken")
  const backlogId = board.columns.get("Backlog")!
  const todoId = board.columns.get("To do")!
  for (const [columnId, count] of [
    [backlogId, 101],
    [todoId, 60],
  ] as const) {
    for (let start = 0; start < count; start += 25)
      await Promise.all(
        Array.from({ length: Math.min(25, count - start) }, (_, index) =>
          createTask(page.request, board, `Card ${start + index}`, columnId),
        ),
      )
  }
  // Backlog's pages arrive late, so To do's page is asked for while Backlog's is on its way.
  await page.route(`**/api/boards/*/columns/${backlogId}/tasks*`, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1_500))
    await route.continue()
  })
  await page.goto(`/p/${board.slug}/board`)
  const backlog = page.getByRole("region", { name: "Backlog", exact: true })
  const todo = page.getByRole("region", { name: "To do", exact: true })
  const toEnd = async (column: typeof backlog) => {
    await column.locator("[data-card-title]").first().hover()
    for (let turn = 0; turn < 8; turn++) await page.mouse.wheel(0, 3_000)
  }
  await expect(backlog.locator("[data-card-title]").first()).toBeVisible()
  await toEnd(backlog)
  await toEnd(todo)
  await expect(todo.locator('li[data-index="59"]')).toBeAttached()
  // Backlog's second page lands; scrolled to its end again, its last card loads too.
  await expect
    .poll(
      async () => {
        await toEnd(backlog)
        return backlog.locator('li[data-index="99"]').count()
      },
      { timeout: 20_000 },
    )
    .toBe(1)
  await expect
    .poll(
      async () => {
        await toEnd(backlog)
        return backlog.locator('li[data-index="100"]').count()
      },
      { timeout: 20_000 },
    )
    .toBe(1)
})

test("after a status change in the panel, Escape leaves focus on the task's card", async ({
  page,
}) => {
  const board = await projectWithBoard(page.request, "Status focus")
  const task = await createTask(page.request, board, unique("Restatus"))
  await openBoard(page, board.slug)
  await page.locator(`[data-task-id="${task.id}"] [data-card-title]`).click()
  const panel = page.getByRole("dialog", { name: new RegExp(`^#${task.number}\\b`) })
  await panel.getByRole("button", { name: /^Status/ }).click()
  await page.getByRole("option", { name: "Done", exact: true }).click()
  const done = page.getByRole("region", { name: "Done", exact: true })
  await expect(done.locator(`[data-task-id="${task.id}"]`)).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(panel).toBeHidden()
  await expect(done.locator(`[data-task-id="${task.id}"] [data-card-title]`)).toBeFocused()
})

test("on a board reached through the app, what closes gives focus back to what opened it", async ({
  page,
}) => {
  const board = await projectWithBoard(page.request, "Focus back")
  const first = await createTask(page.request, board, unique("First"))
  const second = await createTask(page.request, board, unique("Second"))
  await openBoard(page, board.slug)
  const card = (task: { readonly id: string }) =>
    page.locator(`[data-task-id="${task.id}"] [data-card-title]`)
  const dialog = page.getByRole("dialog")
  /** Opens with `open`, closes with Escape, and expects focus back on `opener`. */
  const roundTrip = async (opener: Locator, open: () => Promise<void>) => {
    await open()
    await expect(dialog.first()).toBeVisible()
    await page.keyboard.press("Escape")
    await expect(dialog).toHaveCount(0)
    await expect(opener).toBeFocused()
    // And it stays there: nothing takes it once the overlay is gone.
    await page.waitForTimeout(300)
    await expect(opener).toBeFocused()
  }

  const newTask = page.getByRole("button", { name: "New task", exact: true })
  await roundTrip(newTask, () => newTask.click())
  await card(first).focus()
  await roundTrip(card(first), () => page.keyboard.press("n"))
  await roundTrip(card(first), () => page.keyboard.press("Shift+?"))
  await roundTrip(card(first), () => page.keyboard.press("Control+k"))
  const addColumn = page.getByRole("button", { name: "Add column", exact: true })
  await roundTrip(addColumn, () => addColumn.click())
  const menu = page.getByRole("button", { name: /^Views: / })
  await menu.click()
  await expect(page.getByRole("menu")).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(menu).toBeFocused()
  await page.waitForTimeout(300)
  await expect(menu).toBeFocused()

  // Deleting a card from its menu leaves focus on the card that takes its place; Undo, on the
  // card it brings back.
  await card(first).focus()
  await page.keyboard.press("Shift+F10")
  await page.getByRole("menuitem", { name: "Delete", exact: true }).click()
  await expect(card(first)).toHaveCount(0)
  await expect(card(second)).toBeFocused()
  await page.getByRole("button", { name: "Undo", exact: true }).click()
  await expect(card(first)).toBeFocused()
})

test("while the board first loads, its outline shows", async ({ page }) => {
  const board = await projectWithBoard(page.request, "Slow board")
  // The first load asks for the board by the project's name; later ones by id.
  for (const url of ["**/api/projects/at/*/board*", "**/api/boards/*/view*"])
    await page.route(url, async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 2_000))
      await route.continue()
    })
  await page.goto(`/p/${board.slug}/board`)
  await expect(page.locator("main [aria-busy='true']").first()).toBeVisible()
  await expect(page.getByRole("region", { name: "Tasks by column", exact: true })).toBeVisible()
})

test("an address with filters the board cannot use opens the board with the ones it can", async ({
  page,
}) => {
  const board = await projectWithBoard(page.request, "Bad address")
  const title = unique("Findable")
  await createTask(page.request, board, title)
  await createTask(page.request, board, unique("Other"))
  await page.goto(
    `/p/${board.slug}/board?priority=zzz&assigneeId=garbage&dueBefore=x&text=${encodeURIComponent(title)}`,
  )
  const columns = page.getByRole("region", { name: "Tasks by column", exact: true })
  await expect(columns).toBeVisible({ timeout: 5_000 })
  await expect(columns.getByRole("button", { name: title, exact: true })).toBeVisible()
  await expect(page.locator("[data-card-title]")).toHaveCount(1)
  await expect(page.getByRole("searchbox", { name: "Search this board" })).toHaveValue(title)
  await expect(page.getByRole("button", { name: /^Remove / })).toHaveCount(0)
})

test("renaming a saved view keeps the view and gives it its new name", async ({ page }) => {
  const board = await projectWithBoard(page.request, "Views")
  const view = await api<{ readonly id: string }>(
    page.request,
    "POST",
    `/api/projects/${board.projectId}/saved-filters`,
    { name: "Urgent", filter: { priority: "urgent" } },
  )
  await page.goto(`/p/${board.slug}/board?priority=urgent&view=${view.id}`)
  const views = page.getByRole("button", { name: /^Views: / })
  await expect(views).toHaveText("Urgent")
  await views.click()
  await page.getByRole("menuitem", { name: "Rename view…", exact: true }).click()
  const dialog = page.getByRole("dialog", { name: "Rename view", exact: true })
  const name = dialog.getByLabel("Name", { exact: true })
  // The old name starts selected: typing replaces it.
  await expect(name).toBeFocused()
  await page.keyboard.type("On fire")
  await expect(name).toHaveValue("On fire")
  await dialog.getByRole("button", { name: "Rename", exact: true }).click()
  await expect(dialog).toBeHidden()
  await expect(views).toHaveText("On fire")
  await expect(views).toBeFocused()
  expect(new URL(page.url()).searchParams.get("view")).toBe(view.id)
  const saved = await api<ReadonlyArray<{ readonly id: string; readonly name: string }>>(
    page.request,
    "GET",
    `/api/projects/${board.projectId}/saved-filters`,
  )
  expect(saved.map((one) => [one.id, one.name])).toEqual([[view.id, "On fire"]])
})

test("saved views are one button: it switches, saves, deletes, and the header stays one tidy block", async ({
  page,
}) => {
  const board = await projectWithBoard(page.request, "Many views")
  const task = await createTask(page.request, board, unique("Open beside"))
  const long = "L".repeat(20) + " a view name of eighty characters, the longest one allowed ."
  expect(long).toHaveLength(80)
  for (const [name, priority] of [
    ["Next sprint candidates", "high"],
    ["Urgent only", "urgent"],
    ["Waiting on review", "medium"],
    ["Unassigned backlog", "low"],
    [long, "none"],
  ] as const) {
    await api(page.request, "POST", `/api/projects/${board.projectId}/saved-filters`, {
      name,
      filter: { priority },
    })
  }
  await page.goto(`/p/${board.slug}/board`)
  const views = page.getByRole("button", { name: /^Views: / })
  await expect(views).toHaveText("All tasks")
  // No row of view tabs: one button opens the list.
  await expect(page.getByRole("radio")).toHaveCount(0)

  // Switching to the long view shows its filters; filters matching no view name none of them.
  await views.click()
  await page.getByRole("menuitemradio", { name: long, exact: true }).click()
  await expect(views).toHaveText(long)
  await expect(page.getByRole("button", { name: /^Remove Priority/ })).toBeVisible()

  // Header checks: a task open, a filter on, three widths. Nothing lies on anything, nothing
  // scrolls sideways, and the title keeps its first letters.
  await page.goto(
    `${new URL(page.url()).pathname}${new URL(page.url()).search}&task=${task.number}`,
  )
  await expect(page.getByRole("dialog", { name: new RegExp(`^#${task.number}\\b`) })).toBeVisible()
  for (const width of [1440, 1200, 1024]) {
    await page.setViewportSize({ width, height: 900 })
    const measure = () =>
      page.evaluate(() => {
        const header = document.querySelector("main header")
        const panel = document.querySelector("[role=dialog]")?.getBoundingClientRect()
        const parts = [...(header?.querySelectorAll("button, input, h1") ?? [])]
          .filter((element) => element.getBoundingClientRect().width > 0)
          .filter((element) => element.closest(".sr-only") === null)
        const overlaps: Array<string> = []
        parts.forEach((one, index) => {
          const a = one.getBoundingClientRect()
          for (const other of parts.slice(index + 1)) {
            if (one.contains(other) || other.contains(one)) continue
            const b = other.getBoundingClientRect()
            const x = Math.min(a.right, b.right) - Math.max(a.left, b.left)
            const y = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)
            if (x > 1 && y > 1) overlaps.push(`${one.textContent} / ${other.textContent}`)
          }
        })
        const main = document.querySelector("main")
        return {
          overlaps,
          underPanel: parts.filter(
            (element) => panel !== undefined && element.getBoundingClientRect().right > panel.left,
          ).length,
          sideways: Math.max(0, (main?.scrollWidth ?? 0) - (main?.clientWidth ?? 0)),
          titleKept: (header?.querySelector("h1")?.getBoundingClientRect().width ?? 0) > 60,
        }
      })
    // The panel's room follows the width a frame later.
    await expect
      .poll(measure, { message: `${width} px` })
      .toEqual({ overlaps: [], underPanel: 0, sideways: 0, titleKept: true })
  }
  await page.setViewportSize({ width: 1440, height: 900 })

  // Filters that match a saved view are that view; other filters can be saved as a new one.
  await page.goto(`/p/${board.slug}/board?priority=urgent`)
  await expect(views).toHaveText("Urgent only")
  await page.goto(`/p/${board.slug}/board?text=sprint`)
  await expect(views).toHaveText("Unsaved filters")
  await views.click()
  await page.getByRole("menuitem", { name: "Save as a view…", exact: true }).click()
  const dialog = page.getByRole("dialog", { name: "Save view", exact: true })
  const name = dialog.getByLabel("Name", { exact: true })
  // An empty name is refused and the field keeps focus; a name past 80 characters says so.
  await dialog.getByRole("button", { name: "Save view", exact: true }).click()
  await expect(name).toBeFocused()
  await name.fill(`${long}!`)
  await dialog.getByRole("button", { name: "Save view", exact: true }).click()
  await expect(dialog.getByText(/Keep the name to 80 characters/)).toBeVisible()
  await expect(name).toBeFocused()
  await name.fill("Sprint words")
  await name.press("Enter")
  await expect(dialog).toBeHidden()
  await expect(views).toHaveText("Sprint words")
  await expect(views).toBeFocused()

  // Deleting goes back to all tasks, with focus on the button.
  await views.click()
  await page.getByRole("menuitem", { name: "Delete view…", exact: true }).click()
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete view" }).click()
  await expect(views).toHaveText("All tasks")
  await expect(views).toBeFocused()
})

test("rows keep their own heights after a filter is cleared, and the card menu keeps focus", async ({
  page,
}) => {
  const board = await projectWithBoard(page.request, "Rows project")
  const { slug } = board
  // Short and tagged (taller) cards alternate; only the tagged ones match the search.
  for (let index = 0; index < 12; index += 1) {
    await api(page.request, "POST", `/api/boards/${board.boardId}/tasks`, {
      title: index % 2 === 0 ? `Plain ${index}` : `Tall ${index}`,
      ...(index % 2 === 0 ? {} : { tags: ["area/one", "area/two", "area/three"] }),
    })
  }
  await openBoard(page, slug)
  const [first] = [...board.columns.keys()]
  const last = [...board.columns.keys()].at(-1)!
  const lane = page.getByRole("list", { name: first, exact: true })
  // The cards the column holds; only those near the view are drawn.
  const holds = (count: number) =>
    expect(lane.getByRole("listitem").first()).toHaveAttribute("aria-setsize", String(count))
  await holds(12)
  const search = page.getByRole("searchbox", { name: "Search this board" })
  await search.fill("Tall")
  await holds(6)
  await search.fill("")
  await holds(12)
  await expect
    .poll(() =>
      lane.evaluate((list) => {
        const boxes = [...list.querySelectorAll(":scope > li[data-row-for]")]
          .map((row) => row.firstElementChild!.getBoundingClientRect())
          .toSorted((a, b) => a.top - b.top)
        return boxes.slice(1).every((box, at) => box.top - boxes[at]!.bottom >= 0)
      }),
    )
    .toBe(true)

  // "Move to" from the card's menu: said, and focus stays on the card in its new column.
  const card = page.getByRole("button", { name: "Plain 0", exact: true })
  await card.focus()
  await page.getByRole("button", { name: "Actions for #1", exact: true }).focus()
  await page.keyboard.press("Enter")
  await page.getByRole("menuitem", { name: "Move to", exact: true }).press("ArrowRight")
  await page.getByRole("menuitem", { name: last, exact: true }).press("Enter")
  const done = page.getByRole("region", { name: last, exact: true })
  await expect(done.getByRole("button", { name: "Plain 0", exact: true })).toBeFocused()
  await page.waitForTimeout(1000)
  await expect(done.getByRole("button", { name: "Plain 0", exact: true })).toBeFocused()
})

/** Where a row does not start at the end of the one above it, in every column on screen. */
const misplacedRows = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll("main ul[aria-label]")].flatMap((list) => {
      const boxes = [...list.querySelectorAll(":scope > li[data-row-for]")]
        .map((row) => row.getBoundingClientRect())
        .toSorted((a, b) => a.top - b.top)
      return boxes.slice(1).flatMap((box, at) => {
        const gap = Math.round(box.top - boxes[at]!.bottom)
        return gap === 0 ? [] : [`${list.getAttribute("aria-label")} row ${at + 2}: ${gap} px`]
      })
    }),
  )

test("on a board of 400 tasks, cards never overlap after a due filter or a search is taken off", async ({
  page,
}) => {
  test.setTimeout(300_000)
  await page.setViewportSize({ width: 1440, height: 900 })
  const board = await projectWithBoard(page.request, "Four hundred")
  const objects = ["retry policy", "billing export for EU", "the vendor review", "calendar sync"]
  const columns = [...board.columns.values()]
  for (let start = 0; start < 400; start += 25) {
    await Promise.all(
      Array.from({ length: 25 }, (_, offset) => {
        const index = start + offset
        return api(page.request, "POST", `/api/boards/${board.boardId}/tasks`, {
          // One- to three-line titles: rows of different heights.
          title: `${index} ${objects[index % 4]}${" and the follow-up it needs".repeat(index % 3)}`,
          ...(index % 4 === 0
            ? { dueAt: new Date(Date.now() + (index % 20) * 86_400_000).toISOString() }
            : {}),
          columnId: columns[index % columns.length],
        })
      }),
    )
  }
  await openBoard(page, board.slug)
  await expect(page.locator("main li[data-row-for]").first()).toBeVisible()
  await expect.poll(() => misplacedRows(page)).toEqual([])

  // The reviewer's steps: Due → Next 7 days, then the pill taken off; three times.
  for (let round = 0; round < 3; round += 1) {
    await page.getByRole("button", { name: "Filter", exact: true }).click()
    await page.getByRole("menuitem", { name: "Due" }).click()
    await page.getByRole("menuitemradio", { name: "Next 7 days" }).click()
    const pill = page.getByRole("button", { name: /^Remove Due/ })
    await expect(pill).toBeVisible()
    await page.waitForTimeout(800)
    await pill.click()
    await expect(pill).toHaveCount(0)
    await expect.poll(() => misplacedRows(page), { message: `due round ${round}` }).toEqual([])
  }

  // Then a search for `retry`, cleared.
  const search = page.getByRole("searchbox", { name: "Search this board" })
  for (let round = 0; round < 3; round += 1) {
    await search.pressSequentially("retry", { delay: 70 })
    await page.waitForTimeout(1_200)
    await page.getByRole("button", { name: "Clear", exact: true }).click()
    await expect(search).toHaveValue("")
    await expect.poll(() => misplacedRows(page), { message: `search round ${round}` }).toEqual([])
  }
  // Still right once everything has settled.
  await page.waitForTimeout(3_000)
  expect(await misplacedRows(page)).toEqual([])
})

test("cards of many heights never overlap, however often a search is typed and cleared", async ({
  page,
}) => {
  test.setTimeout(240_000)
  await page.setViewportSize({ width: 1440, height: 900 })
  // A board shaped like the demo's: a long first column of one- and two-line titles, some with a
  // due date, every priority, longer than the screen.
  const board = await projectWithBoard(page.request, "Search rounds")
  const verbs = ["Review", "Draft", "Fix", "Refactor", "Document", "Test", "Ship", "Plan", "Audit"]
  const objects = [
    "the billing export",
    "the onboarding flow",
    "search ranking",
    "the invoice template",
    "retry policy",
    "the audit trail",
    "mobile navigation",
    "the release checklist",
    "calendar sync",
    "the vendor review",
    "data retention",
    "the metrics dashboard",
  ]
  const areas = ["for Q3", "before launch", "in staging", "with support", "for EU customers"]
  const priorities = ["none", "low", "medium", "high", "urgent"]
  const columns = [...board.columns.values()]
  for (let index = 0, seed = 0; index < 70; index += 1) {
    seed = (seed * 7 + 3) % 97
    await api(page.request, "POST", `/api/boards/${board.boardId}/tasks`, {
      title: `${verbs[seed % 9]} ${objects[(seed + index) % 12]} ${areas[index % 5]}`,
      priority: priorities[(seed + index) % 5],
      ...(index % 3 === 0
        ? { dueAt: new Date(Date.now() + index * 86_400_000).toISOString() }
        : {}),
      columnId: columns[index % 3 === 0 ? 0 : index % columns.length],
    })
  }
  await openBoard(page, board.slug)
  const search = page.getByRole("searchbox", { name: "Search this board" })
  const clear = page.getByRole("button", { name: "Clear", exact: true })
  const misplaced = () => misplacedRows(page)
  await expect(page.locator("main li[data-row-for]").first()).toBeVisible()
  await expect.poll(misplaced).toEqual([])
  for (let round = 0; round < 10; round += 1) {
    await search.pressSequentially(round % 2 === 0 ? "vendor" : "audit", { delay: 70 })
    // Cleared once the matching cards are in on most rounds, at once on the others.
    if (round % 3 !== 2) await page.waitForTimeout(1_200)
    if (round % 4 === 3) await search.fill("")
    else await clear.click()
    await expect(search).toHaveValue("")
    await expect.poll(misplaced, { message: `round ${round}` }).toEqual([])
  }
})

test("a search says how many of the board's tasks it shows once the total is in, and its end says the board is whole", async ({
  page,
}) => {
  const board = await projectWithBoard(page.request, "Said counts")
  for (const title of ["Vendor contract", "Plain one", "Plain two"])
    await createTask(page.request, board, title)
  // The board's total comes slowly: until it is in, nothing may claim one.
  await page.route(
    (url) => url.pathname.endsWith("/view") && url.searchParams.get("limit") === "1",
    async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 1_500))
      await route.continue()
    },
  )
  await page.goto(`/p/${board.slug}/board`)
  await expect(page.getByRole("button", { name: "Plain two", exact: true })).toBeVisible()
  const live = page.locator("[data-announcer]")
  const search = page.getByRole("searchbox", { name: "Search this board" })
  await search.fill("vendor")
  await expect(page.getByRole("button", { name: "Plain two", exact: true })).toBeHidden()
  await expect(live).not.toContainText("Showing 1 of 1")
  await expect(live).toContainText("Showing 1 of 3 tasks")
  await search.fill("")
  await expect(live).toContainText("Showing all 3 tasks")
})

test("a task's reference keeps a right-to-left address whole, its number after it", async ({
  page,
}) => {
  const board = await projectWithBoard(page.request, "مشروع تجريبي שלום")
  const title = unique("Probe")
  const task = await createTask(page.request, board, title)
  // Inside its project a task is `#7`; the whole reference shows from another project's task.
  const elsewhere = await projectWithBoard(page.request, "Elsewhere")
  const from = await createTask(page.request, elsewhere, unique("Linking"))
  await api(page.request, "POST", `/api/tasks/${from.id}/links`, {
    targetId: task.id,
    kind: "relates",
  })
  await page.goto(`/p/${elsewhere.slug}/t/${from.number}`)
  const reference = page.locator("a", { hasText: title }).locator("span[dir=ltr]")
  await expect(reference).toContainText(`#${task.number}`)
  // The address is drawn as one piece, and the number to its right, not inside it.
  const placed = await reference.evaluate((element) => {
    const address = element.querySelector("bdi")
    const number = address?.nextSibling
    if (address === null || number === null || number === undefined) return null
    const range = document.createRange()
    range.selectNodeContents(number)
    return {
      address: address.textContent,
      addressEnd: address.getBoundingClientRect().right,
      numberStart: range.getBoundingClientRect().left,
      number: number.textContent,
    }
  })
  expect(placed).not.toBeNull()
  expect(placed!.address).toBe(board.slug)
  expect(placed!.number).toBe(`#${task.number}`)
  expect(placed!.numberStart).toBeGreaterThanOrEqual(placed!.addressEnd - 0.5)
})

test("someone else on the board shows in the top bar, and in the panel of the task they have open", async ({
  page,
  browser,
}) => {
  const board = await projectWithBoard(page.request, "Together")
  const title = unique("Shared look")
  const task = await api<{ number: number }>(
    page.request,
    "POST",
    `/api/boards/${board.boardId}/tasks`,
    { title },
  )
  const someone = await anotherMember(page, browser)
  try {
    await someone.page.goto(`/p/${board.slug}/board?task=${task.number}`)
    await expect(someone.page.getByRole("textbox", { name: "Title", exact: true })).toHaveValue(
      title,
    )

    await page.goto(`/p/${board.slug}/board`)
    await expect(page.getByRole("img", { name: `${someone.name} is here too` })).toBeVisible()
    await page.goto(`/p/${board.slug}/board?task=${task.number}`)
    await expect(
      page.getByRole("img", { name: `${someone.name} is also viewing this task` }),
    ).toBeVisible()
  } finally {
    await someone.context.close()
  }
})

test("a task's activity is folded under its comments and opens on request", async ({ page }) => {
  const board = await projectWithBoard(page.request, "Activity")
  const task = await api<{ number: number }>(
    page.request,
    "POST",
    `/api/boards/${board.boardId}/tasks`,
    { title: unique("Has a past") },
  )
  await page.goto(`/p/${board.slug}/board?task=${task.number}`)
  const toggle = page.getByRole("button", { name: "Activity", exact: true })
  await expect(toggle).toHaveAttribute("aria-expanded", "false")
  await expect(page.getByText("created the task")).toHaveCount(0)
  await toggle.click()
  await expect(toggle).toHaveAttribute("aria-expanded", "true")
  await expect(page.getByText("created the task")).toBeVisible()
})

test("L on a card opens its labels, and the card menu has them too", async ({ page }) => {
  const board = await projectWithBoard(page.request, "Labelled by key")
  const label = await api<{ id: string; name: string }>(
    page.request,
    "POST",
    `/api/projects/${board.projectId}/labels`,
    { name: unique("Bug"), color: "#dc2626" },
  )
  const title = unique("Needs a label")
  await api(page.request, "POST", `/api/boards/${board.boardId}/tasks`, { title })
  await page.goto(`/p/${board.slug}/board`)
  const card = page.getByRole("button", { name: title, exact: true })

  await card.focus()
  await page.keyboard.press("l")
  await page.getByRole("menuitemcheckbox", { name: label.name, exact: true }).click()
  await expect(
    page.getByRole("menuitemcheckbox", { name: label.name, exact: true }),
  ).toHaveAttribute("aria-checked", "true")
  await page.keyboard.press("Escape")
  await expect(card).toBeFocused()

  await card.focus()
  await page.keyboard.press("Shift+F10")
  await page.getByRole("menuitem", { name: /^Labels/ }).press("ArrowRight")
  await page.getByRole("menuitemcheckbox", { name: label.name, exact: true }).click()
  await expect(
    page.getByRole("menuitemcheckbox", { name: label.name, exact: true }),
  ).toHaveAttribute("aria-checked", "false")
  await page.keyboard.press("Escape")
  await page.keyboard.press("Escape")
  // Closed and gone, its submenu too, and the focus back on the card, before the next one opens.
  await expect(page.getByRole("menu")).toHaveCount(0)
  await expect(card).toBeFocused()

  // Escape from the menu its "…" opened gives the focus back to the "…".
  const actions = page.getByRole("button", { name: /^Actions for / }).first()
  await actions.focus()
  await page.keyboard.press("Enter")
  await expect(page.getByRole("menu")).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(page.getByRole("menu")).toHaveCount(0)
  await expect(actions).toBeFocused()
})

test("switching board names it in the heading, the tab and the trail, and says so", async ({
  page,
}) => {
  const { id, slug } = await api<ProjectDetail>(page.request, "POST", "/api/projects", {
    name: unique("Switched"),
  })
  await api(page.request, "POST", `/api/projects/${id}/boards`, { name: "Roadmap" })
  await page.goto(`/p/${slug}/board`)
  const trail = page.getByRole("navigation", { name: "Breadcrumb" })
  // One crumb for the board, its own name (here "Board" too): never "Board / Board".
  await expect(trail.getByText("Board", { exact: true })).toHaveCount(1)
  const switcher = page.getByRole("button", { name: /Switch board$/ })
  await switcher.focus()
  await page.keyboard.press("Enter")
  await page.getByRole("menuitemradio", { name: "Roadmap", exact: true }).focus()
  await page.keyboard.press("Enter")
  await expect(page).toHaveURL(/board=/)
  await expect(page.getByRole("heading", { level: 1 })).toContainText(": Roadmap")
  await expect(page).toHaveTitle(/: Roadmap/)
  await expect(page.locator("[data-announcer]")).toContainText("Roadmap board")
  // The focus stays on the switch, drawn again for the board picked; with the mouse too.
  await expect(page.getByRole("button", { name: /^Roadmap Switch board/ })).toBeFocused()
  await page.getByRole("button", { name: /Switch board$/ }).click()
  await page.getByRole("menuitemradio", { name: "Board", exact: true }).click()
  await expect(page).not.toHaveURL(/board=/)
  await expect(page.getByRole("button", { name: /^Board Switch board/ })).toBeFocused()
})

test("a link to a board the reader cannot see says so and offers the project's board", async ({
  page,
  browser,
}) => {
  const { id, slug } = await api<ProjectDetail>(page.request, "POST", "/api/projects", {
    name: unique("Hidden board"),
  })
  const secret = await api<{ id: string }>(page.request, "POST", `/api/projects/${id}/boards`, {
    name: "Secret",
  })
  await api(page.request, "POST", `/api/boards/${secret.id}/restricted`, { restricted: true })
  const someone = await anotherMember(page, browser)
  try {
    await someone.page.goto(`/p/${slug}/board?board=${secret.id}`)
    await expect(
      someone.page.getByText("This board does not exist or you cannot see it"),
    ).toBeVisible()
    await expect(someone.page.getByText("Check your connection")).toHaveCount(0)
    await expect(someone.page.getByRole("button", { name: "New task" })).toHaveCount(0)
    await expect(
      someone.page.getByRole("link", { name: "Open the project's board", exact: true }),
    ).toBeVisible()
  } finally {
    await someone.context.close()
  }
})

test("Escape in the task panel's labels list closes the list, and the panel stays", async ({
  page,
}) => {
  const board = await projectWithBoard(page.request, "Escape labels")
  await api(page.request, "POST", `/api/projects/${board.projectId}/labels`, {
    name: unique("Bug"),
    color: "#dc2626",
  })
  const title = unique("Labelled in the panel")
  const created = await api<{ number: number }>(
    page.request,
    "POST",
    `/api/boards/${board.boardId}/tasks`,
    { title },
  )
  await page.goto(`/p/${board.slug}/board?task=${created.number}`)
  const panel = page.getByRole("dialog", { name: new RegExp(title) })
  await expect(panel).toBeVisible()
  const labels = panel.getByRole("combobox", { name: "Labels" })
  await labels.click()
  await expect(page.getByRole("listbox")).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(page.getByRole("listbox")).toHaveCount(0)
  await expect(panel).toBeVisible()
  await expect(labels).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(panel).toBeHidden()
})

test("Escape in a dialog's select closes the list, and the dialog stays", async ({ page }) => {
  const board = await projectWithBoard(page.request, "Escape select")
  await page.goto(`/p/${board.slug}/board`)
  await page.getByRole("button", { name: "New task", exact: true }).click()
  const dialog = page.getByRole("dialog", { name: "New task", exact: true })
  const priority = dialog.getByRole("button", { name: /^Priority/ })
  await priority.click()
  await expect(page.getByRole("listbox")).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(page.getByRole("listbox")).toHaveCount(0)
  await expect(dialog).toBeVisible()
  await expect(priority).toBeFocused()
  // Nothing was changed: the next Escape closes the dialog without asking.
  await page.keyboard.press("Escape")
  await expect(dialog).toBeHidden()
})
