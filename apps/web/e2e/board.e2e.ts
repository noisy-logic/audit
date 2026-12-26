import { expect, test } from "@playwright/test"
import { api, enableCalendar, paragraph, randomProjectKey, unique } from "./helpers.ts"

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
  // `has` locators resolve inside each candidate card, so anchor the title match at the page.
  const handle = todo
    .getByRole("listitem")
    .filter({ has: page.getByRole("button", { name: title, exact: true }) })
    .getByRole("button", { name: /^Drag [A-Z]+-\d+$/ })
  await expect(card).toBeVisible()

  // Pointer drag: dnd-kit's pointer sensor needs movement past its activation distance.
  const from = await handle.boundingBox()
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

  // Home's New task menu.
  await page.goto("/")
  await page.getByRole("button", { name: "New task", exact: true }).click()
  await page.getByRole("menuitem", { name: new RegExp(`${key}`) }).click()
  await createInDialog(unique("From home"))

  // Quick add in the column.
  const quick = unique("From quick add")
  await page.getByRole("textbox", { name: "Add a task to To do", exact: true }).fill(quick)
  await page.getByRole("textbox", { name: "Add a task to To do", exact: true }).press("Enter")
  await expect(todo.getByRole("button", { name: quick, exact: true })).toBeVisible()
})

test("the create dialogs of projects, chat and calendar create what they say", async ({ page }) => {
  await enableCalendar(page.request)
  // New project.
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

  // New channel.
  const channelName = unique("dialog room").toLowerCase().replaceAll(" ", "-")
  await page.goto("/chat")
  await page.getByRole("button", { name: "New channel", exact: true }).click()
  const channelDialog = page.getByRole("dialog", { name: "New channel", exact: true })
  await channelDialog.getByLabel("Name", { exact: true }).fill(channelName)
  await channelDialog.getByRole("button", { name: "Create channel", exact: true }).click()
  await expect(channelDialog).toBeHidden()
  await expect(page).toHaveURL(/\/c\/[0-9a-f-]{36}/)

  // Create task from a message.
  const messageText = unique("Turn me into a task")
  const composer = page.getByRole("textbox", { name: /^Message / })
  await composer.click()
  await page.keyboard.type(messageText)
  await page.keyboard.press("Enter")
  const message = page.getByRole("article").filter({ hasText: messageText }).first()
  await message.click({ button: "right" })
  await page.getByRole("menuitem", { name: "Create task", exact: true }).click()
  const taskDialog = page.getByRole("dialog", { name: "Create task from message", exact: true })
  await taskDialog.getByRole("combobox", { name: "Project" }).click()
  await page.getByRole("option", { name: new RegExp(projectName) }).click()
  // The project list is still closing: its options would match too.
  await expect(page.getByRole("option")).toHaveCount(0)
  await taskDialog.getByRole("combobox", { name: "Board" }).click()
  await page.getByRole("option").first().click()
  await taskDialog.getByRole("button", { name: "Create task", exact: true }).click()
  await expect(taskDialog).toBeHidden()
  await page.goto(`/p/${key}/board`)
  await expect(page.getByRole("button", { name: new RegExp(messageText) }).first()).toBeVisible()

  // New event.
  const eventTitle = unique("Dialog event")
  await page.goto("/x/calendar/?new=1&view=agenda")
  const eventDialog = page.getByRole("dialog")
  await eventDialog.getByLabel("Title", { exact: true }).fill(eventTitle)
  await eventDialog.locator("button[type=submit][form=event-form]").click()
  await expect(eventDialog).toBeHidden()
  await expect(page.getByText(eventTitle).first()).toBeVisible()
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
  const live = page.locator("[id^='DndLiveRegion']")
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

  await page.goto(`/p/${key.toLowerCase()}/list`)
  await expect(page).toHaveURL(new RegExp(`/p/${key}/list$`))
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

  // Tab goes from the focused card to its own grip, checkbox and menu, then leaves the cards.
  await page.keyboard.press("Tab")
  await expect(page.locator(":focus")).toHaveAttribute("aria-label", /^Drag [A-Z]+-\d+$/)
  await page.keyboard.press("Tab")
  await expect(page.locator(":focus")).toHaveAttribute("aria-label", /^Select [A-Z]+-\d+$/)
  await page.keyboard.press("Tab")
  await expect(page.locator(":focus")).toHaveAttribute("aria-label", /^Actions for [A-Z]+-\d+$/)
  await page.keyboard.press("Tab")
  await expect(page.locator(":focus")).not.toHaveAttribute("data-card-title", "")

  // Collapsing a column keeps focus on its toggle.
  await todo.getByRole("button", { name: "Collapse To do", exact: true }).click()
  await expect(page.getByRole("button", { name: "Expand To do", exact: true })).toBeFocused()
  await page.keyboard.press("Enter")
  await expect(page.getByRole("button", { name: "Collapse To do", exact: true })).toBeFocused()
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
