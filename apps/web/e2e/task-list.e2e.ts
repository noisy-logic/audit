import { expect, test, type APIRequestContext, type Page } from "@playwright/test"
import { anotherMember, api, unique } from "./helpers.ts"

interface Project {
  readonly id: string
  readonly slug: string
  readonly name: string
  readonly boardId: string
  readonly columns: ReadonlyMap<string, string>
}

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

const task = (
  request: APIRequestContext,
  where: Project,
  title: string,
  extra: Record<string, unknown> = {},
) =>
  api<{ id: string; number: number }>(request, "POST", `/api/boards/${where.boardId}/tasks`, {
    title,
    columnId: where.columns.get("To do"),
    ...extra,
  })

const table = (page: Page, where: Project) =>
  page.getByRole("table", { name: `Tasks of ${where.name}`, exact: true })
const row = (page: Page, where: Project, title: string) =>
  table(page, where)
    .getByRole("row")
    .filter({
      has: page.getByRole("link", { name: title, exact: true }),
    })

test("the list shows the project's tasks as a table, sorted by the server", async ({ page }) => {
  const where = await project(page.request, "List table")
  const low = await task(page.request, where, "Low one", { priority: "low" })
  await task(page.request, where, "Urgent one", {
    priority: "urgent",
    dueAt: "2030-01-02T00:00:00.000Z",
  })
  await api(page.request, "PATCH", `/api/tasks/${low.id}`, { tags: ["e2e-list"] })

  await page.goto(`/p/${where.slug}/list`)
  const urgent = row(page, where, "Urgent one")
  await expect(urgent).toBeVisible()
  await expect(urgent.getByRole("cell", { name: "To do", exact: true })).toBeVisible()
  await expect(urgent.getByRole("cell", { name: "Urgent", exact: true })).toBeVisible()
  await expect(row(page, where, "Low one").getByRole("cell", { name: "#e2e-list" })).toBeVisible()
  await expect(
    row(page, where, "Low one").getByRole("cell", { name: `#${low.number}`, exact: true }),
  ).toBeVisible()

  const priority = page.getByRole("columnheader", { name: "Priority" })
  await priority.getByRole("button").click()
  await expect(priority).toHaveAttribute("aria-sort", "ascending")
  await expect(page).toHaveURL(/sort=priority/)
  const titles = () =>
    table(page, where).locator("[data-task-id] a[id^='board-card-']").allInnerTexts()
  await expect.poll(titles).toEqual(["Low one", "Urgent one"])
  await priority.getByRole("button").click()
  await expect(priority).toHaveAttribute("aria-sort", "descending")
  await expect.poll(titles).toEqual(["Urgent one", "Low one"])
})

test("the list's filters and saved views are the board's", async ({ page }) => {
  const where = await project(page.request, "List filters")
  await task(page.request, where, "High priority", { priority: "high" })
  await task(page.request, where, "No priority")

  await page.goto(`/p/${where.slug}/list`)
  await page.getByRole("button", { name: "Filter", exact: true }).click()
  await page.getByRole("menuitem", { name: "Priority" }).click()
  await page.getByRole("menuitemradio", { name: "High" }).click()
  await expect(page).toHaveURL(/priority=high/)
  await expect(row(page, where, "High priority")).toBeVisible()
  await expect(row(page, where, "No priority")).toHaveCount(0)

  await page.getByRole("button", { name: /^Views: / }).click()
  await page.getByRole("menuitem", { name: "Save as a view…", exact: true }).click()
  const name = unique("Urgent work")
  const dialog = page.getByRole("dialog", { name: "Save view" })
  await dialog.getByLabel("Name").fill(name)
  await dialog.getByRole("button", { name: "Save view" }).click()
  await expect(page.getByRole("button", { name: `Views: ${name}` })).toBeVisible()

  // The same view on the board.
  await page.goto(`/p/${where.slug}/board`)
  await page.getByRole("button", { name: /^Views: / }).click()
  await page.getByRole("menuitemradio", { name }).click()
  await expect(page.getByRole("button", { name: "High priority", exact: true })).toBeVisible()
  await expect(page.getByRole("button", { name: "No priority", exact: true })).toHaveCount(0)
})

test("selected rows move together from the bulk bar", async ({ page }) => {
  const where = await project(page.request, "List bulk")
  await task(page.request, where, "First pick")
  await task(page.request, where, "Second pick")
  await page.goto(`/p/${where.slug}/list`)

  await page.getByRole("link", { name: "First pick", exact: true }).focus()
  await page.keyboard.press("x")
  await page.keyboard.press("ArrowDown")
  await page.keyboard.press("x")
  const bar = page.getByRole("toolbar", { name: "Selected tasks" })
  await expect(bar).toContainText("2 selected")
  await bar.getByRole("button", { name: "Move to" }).click()
  await page.getByRole("menuitem", { name: "Done", exact: true }).click()
  await expect(
    row(page, where, "First pick").getByRole("cell", { name: "Done", exact: true }),
  ).toBeVisible()
  await expect(
    row(page, where, "Second pick").getByRole("cell", { name: "Done", exact: true }),
  ).toBeVisible()
})

test("a key right after an arrow acts on the row it moved to", async ({ page }) => {
  const where = await project(page.request, "List keys")
  await task(page.request, where, "Quick first")
  await task(page.request, where, "Quick second")
  await page.goto(`/p/${where.slug}/list`)

  await page.getByRole("link", { name: "Quick first", exact: true }).focus()
  // All three before the next frame, as they queue up on a busy machine.
  await page.evaluate(() => {
    for (const key of ["x", "ArrowDown", "x"])
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
      )
  })
  await expect(page.getByRole("toolbar", { name: "Selected tasks" })).toContainText("2 selected")
})

test("a row opens the side panel; up and down walk the list; Escape gives focus back", async ({
  page,
}) => {
  const where = await project(page.request, "List panel")
  const first = await task(page.request, where, "Panel first")
  const second = await task(page.request, where, "Panel second")
  await page.goto(`/p/${where.slug}/list`)
  await page.getByRole("link", { name: "Panel first", exact: true }).click()
  await expect(page).toHaveURL(new RegExp(`task=${first.number}`))
  const panel = page.getByRole("dialog", { name: /Panel first/ })
  await expect(panel).toBeVisible()
  await panel.focus()
  await page.keyboard.press("ArrowDown")
  await expect(page).toHaveURL(new RegExp(`task=${second.number}`))
  await expect(page.getByRole("dialog", { name: /Panel second/ })).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(page.getByRole("dialog")).toBeHidden()
  await expect(page.getByRole("link", { name: "Panel second", exact: true })).toBeFocused()
})

test("Down, Down and Escape pressed at once go two rows on and leave the focus there", async ({
  page,
}) => {
  const where = await project(page.request, "List quick keys")
  await task(page.request, where, "Quick first")
  await task(page.request, where, "Quick second")
  await task(page.request, where, "Quick third")
  await page.goto(`/p/${where.slug}/list`)
  const panel = page.getByRole("dialog")
  const slow = await page.context().newCDPSession(page)
  // Twice each: opened again, the panel still knows the task the last round ended on.
  for (const [downs, last] of [
    [1, "Quick second"],
    [1, "Quick second"],
    [2, "Quick third"],
    [2, "Quick third"],
  ] as const) {
    await page.getByRole("link", { name: "Quick first", exact: true }).click()
    await expect(page.getByRole("dialog", { name: /Quick first/ })).toBeVisible()
    await panel.focus()
    // No wait in between, on a slow machine: the address names each task a while after the key.
    await slow.send("Emulation.setCPUThrottlingRate", { rate: 6 })
    for (let step = 0; step < downs; step += 1) await page.keyboard.press("ArrowDown")
    await page.keyboard.press("Escape")
    await slow.send("Emulation.setCPUThrottlingRate", { rate: 1 })
    await expect(panel).toBeHidden()
    await expect(page.getByRole("link", { name: last, exact: true })).toBeFocused()
    await expect(page).not.toHaveURL(/task=/)
  }
})

test("a key pressed while the panel slides out acts on the row it went to", async ({ page }) => {
  const where = await project(page.request, "List next key")
  await task(page.request, where, "Next first")
  await task(page.request, where, "Next second")
  await task(page.request, where, "Next third")
  await page.goto(`/p/${where.slug}/list`)
  const named = (title: string) => page.getByRole("dialog", { name: new RegExp(title) })
  await page.getByRole("link", { name: "Next first", exact: true }).click()
  await expect(named("Next first")).toBeVisible()
  await named("Next first").focus()
  await page.keyboard.press("ArrowDown")
  await expect(named("Next second")).toBeVisible()
  // The row has the focus while the panel is still on its way out, not once it is gone.
  await page.evaluate(() => {
    document.addEventListener(
      "focusin",
      () =>
        (document.body.dataset["leaving"] = String(
          document.querySelector("[role=dialog]") !== null,
        )),
      { once: true },
    )
  })
  await page.keyboard.press("Escape")
  await expect(page.getByRole("link", { name: "Next second", exact: true })).toBeFocused()
  await expect(page.locator("body")).toHaveAttribute("data-leaving", "true")
  // Opened again at once, it takes the focus as any opening does.
  await page.keyboard.press("Enter")
  await expect(named("Next second")).toBeVisible()
  await expect
    .poll(() => page.evaluate(() => document.activeElement?.closest("[role=dialog]") !== null))
    .toBe(true)
  await page.keyboard.press("ArrowDown")
  await expect(named("Next third")).toBeVisible()
})

test("someone else's change patches the row, and takes it out once it no longer matches", async ({
  page,
  browser,
}) => {
  const where = await project(page.request, "List live")
  const created = await task(page.request, where, "Live row", { priority: "high" })
  const someone = await anotherMember(page, browser)
  try {
    await page.goto(`/p/${where.slug}/list?priority=high`)
    await expect(row(page, where, "Live row")).toBeVisible()
    await api(someone.page.request, "POST", `/api/tasks/${created.id}/move`, {
      columnId: where.columns.get("In progress"),
    })
    await expect(
      row(page, where, "Live row").getByRole("cell", { name: "In progress", exact: true }),
    ).toBeVisible()
    await api(someone.page.request, "PATCH", `/api/tasks/${created.id}`, {
      title: "Live row renamed",
    })
    await expect(row(page, where, "Live row renamed")).toBeVisible()
    await api(someone.page.request, "PATCH", `/api/tasks/${created.id}`, { priority: "low" })
    await expect(row(page, where, "Live row renamed")).toHaveCount(0)
  } finally {
    await someone.context.close()
  }
})

test("hundreds of tasks: only the rows in view are drawn, and the rest load on scrolling", async ({
  page,
}) => {
  const where = await project(page.request, "List long")
  const create = (index: number) =>
    task(page.request, where, `Row ${String(index).padStart(3, "0")}`)
  // Tasks sent together are numbered in any order: the first and the last go alone.
  await create(0)
  for (let start = 1; start < 299; start += 50)
    await Promise.all(
      Array.from({ length: Math.min(50, 299 - start) }, (_, index) => create(start + index)),
    )
  await create(299)
  await page.goto(`/p/${where.slug}/list?sort=number`)
  await expect(table(page, where)).toHaveAttribute("aria-rowcount", "301")
  await expect(row(page, where, "Row 000")).toBeVisible()
  expect(await page.locator("[data-task-id]").count()).toBeLessThan(80)
  const scroller = table(page, where).getByRole("rowgroup").nth(1)
  // To the end again and again: each page makes the list longer when it arrives.
  await expect(async () => {
    await scroller.evaluate((node) => node.scrollBy(0, 4000))
    await expect(row(page, where, "Row 299")).toBeVisible({ timeout: 250 })
  }).toPass({ timeout: 15_000 })
})

test("Space on a row opens it as Enter does; the focused row stays drawn while the list scrolls", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const where = await project(page.request, "List space")
  for (let start = 0; start < 120; start += 40)
    await Promise.all(
      Array.from({ length: 40 }, (_, index) =>
        task(page.request, where, `Space ${String(start + index).padStart(3, "0")}`),
      ),
    )
  await page.goto(`/p/${where.slug}/list?sort=number`)
  await expect(table(page, where)).toHaveAttribute("aria-rowcount", "121")
  const name = (await table(page, where).locator("[data-task-id] a").first().textContent()) ?? ""
  const link = table(page, where).getByRole("link", { name, exact: true })
  const scroller = table(page, where).getByRole("rowgroup").nth(1)
  const scrolled = () => scroller.evaluate((element) => [window.scrollY, element.scrollTop])

  // Space opens the row's panel, and nothing scrolls.
  await link.focus()
  const before = await scrolled()
  await page.keyboard.press("Space")
  await expect(page.getByRole("dialog", { name: new RegExp(name) })).toBeVisible()
  expect(await scrolled()).toEqual(before)
  await page.keyboard.press("Escape")
  await expect(page.getByRole("dialog")).toBeHidden()
  await expect(link).toBeFocused()

  // Scrolled far from it, by the wheel and by Page Down: the row keeps its element and the focus.
  await scroller.hover()
  for (let turn = 0; turn < 6; turn++) await page.mouse.wheel(0, 1500)
  await expect.poll(() => scroller.evaluate((element) => element.scrollTop)).toBeGreaterThan(2000)
  await expect(link).toBeFocused()
  await scroller.evaluate((element) => element.scrollTo(0, 0))
  for (let press = 0; press < 8; press++) await page.keyboard.press("PageDown")
  await expect.poll(() => scroller.evaluate((element) => element.scrollTop)).toBeGreaterThan(2000)
  await expect(link).toBeFocused()
  await page.keyboard.press("Space")
  await expect(page.getByRole("dialog", { name: new RegExp(name) })).toBeVisible()
})

test("at phone width the list fits; the project switcher keeps the list", async ({ page }) => {
  const where = await project(page.request, "List phone")
  await task(page.request, where, "Phone row")
  await page.setViewportSize({ width: 375, height: 800 })
  await page.goto(`/p/${where.slug}/list`)
  await expect(page.getByRole("link", { name: "Phone row", exact: true })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)

  await page.setViewportSize({ width: 1440, height: 900 })
  const other = await project(page.request, "List switch")
  await page.goto(`/p/${where.slug}/list`)
  await page.getByRole("button", { name: "Switch project" }).click()
  await page.getByRole("link", { name: other.name, exact: true }).click()
  await expect(page).toHaveURL(new RegExp(`/p/${other.slug}/list`))
  await expect(page.getByRole("link", { name: "List", exact: true }).first()).toBeVisible()
})

test("the bulk bar labels the selected rows; the filters find them by kind of column and state", async ({
  page,
}) => {
  const where = await project(page.request, "List labels")
  const label = await api<{ id: string; name: string }>(
    page.request,
    "POST",
    `/api/projects/${where.id}/labels`,
    { name: unique("Bug"), color: "#dc2626" },
  )
  await task(page.request, where, "Open one")
  await task(page.request, where, "Finished one", { columnId: where.columns.get("Done") })
  await page.goto(`/p/${where.slug}/list`)

  await page.getByRole("link", { name: "Open one", exact: true }).focus()
  await page.keyboard.press("x")
  const bar = page.getByRole("toolbar", { name: "Selected tasks" })
  await bar.getByRole("button", { name: "Label", exact: true }).click()
  await page.getByRole("menuitemcheckbox", { name: label.name, exact: true }).click()
  await expect(row(page, where, "Open one")).toContainText(label.name)
  // A label is a check that stays open: Escape closes it before the filters are used.
  await page.keyboard.press("Escape")
  await expect(page.getByRole("menu")).toHaveCount(0)

  await page.getByRole("button", { name: "Filter", exact: true }).click()
  await page.getByRole("menuitem", { name: "Open or done" }).click()
  // "Done" is a kind of column too, and the pointer may have opened that list on its way.
  await page
    .getByRole("menu", { name: "Open or done" })
    .getByRole("menuitemradio", { name: "Done" })
    .click()
  await expect(page).toHaveURL(/completed=true/)
  await expect(row(page, where, "Finished one")).toBeVisible()
  await expect(row(page, where, "Open one")).toHaveCount(0)

  await page.goto(`/p/${where.slug}/list?category=todo`)
  await expect(row(page, where, "Open one")).toBeVisible()
  await expect(row(page, where, "Finished one")).toHaveCount(0)
})

test("Group by puts each row under its group's heading, and the address keeps it", async ({
  page,
}) => {
  const where = await project(page.request, "Grouped list")
  await task(page.request, where, "Urgent one", { priority: "urgent" })
  await task(page.request, where, "Low one", { priority: "low" })
  await task(page.request, where, "Another urgent", { priority: "urgent" })
  await page.goto(`/p/${where.slug}/list`)

  await page.getByRole("button", { name: /^Views: / }).click()
  await page.getByRole("menuitem", { name: "Group by" }).click()
  await page.getByRole("menuitemradio", { name: "Priority", exact: true }).click()
  await expect(page).toHaveURL(/groupBy=priority/)

  const headings = table(page, where).getByRole("columnheader", { name: /^(Urgent|Low)/ })
  await expect(headings).toHaveText(["Urgent2", "Low1"])
  const titles = table(page, where).locator("[data-task-id] a[id^='board-card-']")
  await expect(titles).toHaveText(["Urgent one", "Another urgent", "Low one"])

  await page.reload()
  await expect(headings).toHaveCount(2)
})

test('a row has the card\'s menu: right click moves it, "…" and L change its labels', async ({
  page,
}) => {
  const where = await project(page.request, "Row menu")
  const label = await api<{ id: string; name: string }>(
    page.request,
    "POST",
    `/api/projects/${where.id}/labels`,
    { name: unique("Bug"), color: "#dc2626" },
  )
  await task(page.request, where, "Menu row")
  await page.goto(`/p/${where.slug}/list`)
  const shown = row(page, where, "Menu row")

  await shown.click({ button: "right" })
  await page.getByRole("menuitem", { name: /^Move to/ }).click()
  await page.getByRole("menuitem", { name: "Done", exact: true }).click()
  await expect(shown).toContainText("Done")

  await shown.getByRole("button", { name: /^Actions for / }).click()
  await page.getByRole("menuitem", { name: /^Labels/ }).click()
  await page.getByRole("menuitemcheckbox", { name: label.name, exact: true }).click()
  await expect(shown).toContainText(label.name)
  await page.keyboard.press("Escape")
  // Gone, and the focus back on the "…", before the next menu is asked for.
  await expect(page.getByRole("menu")).toHaveCount(0)
  await expect(shown.getByRole("button", { name: /^Actions for / })).toBeFocused()

  const title = page.getByRole("link", { name: "Menu row", exact: true })
  await title.focus()
  await page.keyboard.press("l")
  await page.getByRole("menuitemcheckbox", { name: label.name, exact: true }).click()
  await expect(shown).not.toContainText(label.name)
  await page.keyboard.press("Escape")
  await expect(title).toBeFocused()

  // Escape from the menu "…" opened gives the focus back to the "…".
  const actions = shown.getByRole("button", { name: /^Actions for / })
  await actions.focus()
  await page.keyboard.press("Enter")
  await expect(page.getByRole("menu")).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(page.getByRole("menu")).toHaveCount(0)
  await expect(actions).toBeFocused()
})

test("a row's menu ends with Delete; after a delete the focus is on the row now in its place", async ({
  page,
}) => {
  const where = await project(page.request, "List delete")
  for (const title of ["Delete first", "Delete second", "Delete third"])
    await task(page.request, where, title)
  await page.goto(`/p/${where.slug}/list?sort=number`)
  const remove = async (title: string) => {
    await row(page, where, title)
      .getByRole("button", { name: /^Actions for / })
      .focus()
    await page.keyboard.press("Enter")
    const menu = page.getByRole("menu")
    // Delete is last, in a group of its own.
    await expect(menu.getByRole("menuitem").last()).toHaveText("Delete")
    await menu.getByRole("menuitem", { name: "Delete", exact: true }).focus()
    await page.keyboard.press("Enter")
    await expect(row(page, where, title)).toHaveCount(0)
  }
  // The next row; the previous one when it was the last; the search when none is left.
  await remove("Delete first")
  await expect(row(page, where, "Delete second").locator(":focus")).toHaveCount(1)
  await remove("Delete third")
  await expect(row(page, where, "Delete second").locator(":focus")).toHaveCount(1)
  await remove("Delete second")
  await expect(page.getByRole("searchbox", { name: "Search this list" })).toBeFocused()
})

test("after a delete from the bulk bar the focus is on the row now in their place", async ({
  page,
}) => {
  const where = await project(page.request, "List bulk delete")
  for (const title of ["Bulk first", "Bulk second", "Bulk third"])
    await task(page.request, where, title)
  await page.goto(`/p/${where.slug}/list?sort=number`)
  await page.getByRole("link", { name: "Bulk second", exact: true }).focus()
  await page.keyboard.press("x")
  await page
    .getByRole("toolbar", { name: "Selected tasks" })
    .getByRole("button", { name: "Delete", exact: true })
    .click()
  await expect(row(page, where, "Bulk second")).toHaveCount(0)
  await expect(page.getByRole("link", { name: "Bulk third", exact: true })).toBeFocused()
})

test("a filtered list's count leaves out a task deleted while Undo is on offer", async ({
  page,
}) => {
  const where = await project(page.request, "List count")
  for (const title of ["Counted one", "Counted two", "Other"])
    await task(page.request, where, title)
  await page.goto(`/p/${where.slug}/list?sort=number`)
  await page.getByRole("searchbox", { name: "Search this list" }).fill("Counted one")
  await expect(row(page, where, "Counted two")).toHaveCount(0)
  await expect(page.getByText(/^Showing 1 of \d+$/)).toBeVisible()
  const all = Number((await page.getByText(/^Showing 1 of \d+$/).innerText()).split(" ").at(-1))
  await row(page, where, "Counted one")
    .getByRole("button", { name: /^Actions for / })
    .click()
  await page.getByRole("menuitem", { name: "Delete", exact: true }).click()
  await expect(row(page, where, "Counted one")).toHaveCount(0)
  // At once, while Undo is still offered: the count follows what is shown.
  await expect(page.getByText(`Showing 0 of ${all - 1}`, { exact: true })).toBeVisible({
    timeout: 3000,
  })
})

test("rows grow with the text size", async ({ page }) => {
  const where = await project(page.request, "List text size")
  await task(page.request, where, "Large text row")
  // Text at 200 %, as a browser's default font size of 32 px gives.
  await page.addInitScript(() => {
    document.addEventListener("DOMContentLoaded", () => {
      document.documentElement.style.fontSize = "200%"
    })
  })
  await page.goto(`/p/${where.slug}/list`)
  await expect(row(page, where, "Large text row")).toBeVisible()
  const box = await row(page, where, "Large text row").boundingBox()
  // 44 px at 100 %: twice that at 200 %.
  expect(box?.height).toBeGreaterThanOrEqual(88)
})
