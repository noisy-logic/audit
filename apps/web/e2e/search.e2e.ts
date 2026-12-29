/**
 * Search: a task found by its words and its tag, narrowed by type, project and time, a project's
 * address first searching only it, further pages, the keyboard, the palette listing the same hits
 * in the same order, and an installed component's results as a group of their own.
 */
import { expect, test, type Page } from "@playwright/test"
import { turnOnBundled } from "./components-shared.ts"
import { api, unique } from "./helpers.ts"
import { createProject, createTask, expectAccessible, searchable } from "./home-shared.ts"

const results = (page: Page) => page.getByRole("region", { name: "Results", exact: true })

const palette = (page: Page) => page.getByRole("dialog", { name: "Search or run a command" })

test("finds a task by its words and by its tag, narrows by type and project, and opens it", async ({
  page,
}) => {
  const project = await createProject(page.request, "Search project")
  const word = `zq${Date.now().toString(36)}`
  const tag = `xref${Date.now().toString(36)}`
  const title = unique("Searchable task")
  const task = await createTask(page.request, project, title, {
    description: {
      type: "doc",
      content: [
        {
          type: "paragraph",
          // A `#tag` the editor wrote: a tag node, as typing it in the description makes one.
          content: [
            { type: "text", text: `The ${word} appears here. ` },
            { type: "tag", attrs: { path: tag } },
          ],
        },
      ],
    },
  })
  await searchable(page.request, title)

  await page.goto(`/search?q=${word}`)
  await expect(results(page).getByRole("link", { name: title })).toBeVisible({ timeout: 20_000 })

  // Typed in the field, the address follows.
  const field = page.getByRole("searchbox", { name: "Search", exact: true })
  await field.fill(`tag:${tag}`)
  await expect(page).toHaveURL(new RegExp(`q=tag%3A${tag}`))
  await expect(results(page).getByRole("link", { name: title })).toBeVisible({ timeout: 20_000 })

  // Narrowed to projects only, the task is gone; to tasks of its project, it is back.
  await page.getByRole("button", { name: "Filter", exact: true }).click()
  await page.getByRole("menuitem", { name: "Type" }).click()
  await page.getByRole("menuitemcheckbox", { name: "Projects" }).click()
  await page.keyboard.press("Escape")
  await expect(results(page).getByRole("link", { name: title })).toBeHidden()
  await page.goto(`/search?q=${word}&types=task&project=${project.id}`)
  const hit = results(page).getByRole("link", { name: title })
  await expect(hit).toBeVisible()

  // ↓ from the field reaches the first result; Enter opens it.
  await page.getByRole("searchbox", { name: "Search", exact: true }).focus()
  await page.keyboard.press("ArrowDown")
  await expect(hit).toBeFocused()
  await page.keyboard.press("Enter")
  await expect(page).toHaveURL(new RegExp(`/p/${project.slug}/t/${task.number}$`))
})

test("a project's address first searches only it, and its task by number comes first", async ({
  page,
}) => {
  const word = `only${Date.now().toString(36)}`
  const mine = await createProject(page.request, "Narrow here")
  const other = await createProject(page.request, "Narrow there")
  const here = await createTask(page.request, mine, `${word} here`)
  await createTask(page.request, other, `${word} there`)
  await searchable(page.request, `${word} here`)
  await searchable(page.request, `${word} there`)

  await page.goto(`/search?q=${encodeURIComponent(`${mine.slug}/${word}`)}`)
  await expect(page.getByText("Only in")).toContainText(mine.name)
  await expect(results(page).getByRole("link", { name: `${word} here` })).toBeVisible()
  await expect(results(page).getByRole("link", { name: `${word} there` })).toBeHidden()

  await page.goto(`/search?q=${encodeURIComponent(`${mine.slug}#${here.number}`)}`)
  await expect(results(page).getByRole("link").first()).toHaveText(`${word} here`)
})

test("more results come a page at a time, and the palette ranks as the page does", async ({
  page,
}) => {
  const project = await createProject(page.request, "Many hits")
  const word = `many${Date.now().toString(36)}`
  for (let index = 1; index <= 24; index++) {
    await createTask(page.request, project, `${word} item ${index}`)
  }
  await searchable(page.request, `${word} item 24`)
  await expect
    .poll(
      async () =>
        (
          await api<{ hits: ReadonlyArray<unknown>; nextCursor: string | null }>(
            page.request,
            "GET",
            `/api/search?q=${word}&limit=50`,
          )
        ).hits.length,
      { timeout: 20_000 },
    )
    .toBe(24)

  await page.goto(`/search?q=${word}`)
  const links = results(page).getByRole("link")
  await expect(links).toHaveCount(20)
  const pageOrder = await links.allTextContents()
  await page.getByRole("button", { name: "Show more results" }).click()
  await expect(links).toHaveCount(24)

  // The palette lists the same first hits in the same order, five of a kind, then the rest.
  await page.keyboard.press("Control+k")
  await palette(page).getByRole("combobox").fill(word)
  const tasks = palette(page).getByRole("group", { name: "Tasks", exact: true })
  const options = tasks.getByRole("option")
  await expect(options.first().locator("[dir=auto]").first()).toHaveText(pageOrder[0]!)
  // Each option's own label, its first `dir=auto` part (the hint is the second).
  const shown = await options.evaluateAll((all) =>
    all.map((option) => option.querySelector("[dir=auto]")?.textContent ?? ""),
  )
  expect(shown).toEqual([...pageOrder.slice(0, 5), "More tasks"])

  // Its last row opens the page for everything.
  await palette(page)
    .getByRole("option", { name: `Search everything for “${word}”` })
    .click()
  await expect(page).toHaveURL(new RegExp(`/search\\?q=${word}$`))
})

test("the palette groups what it finds by kind, tasks among them however many docs match", async ({
  page,
}) => {
  const project = await createProject(page.request, "Kinds")
  const word = `kind${Date.now().toString(36)}`
  // More docs than the search's first page: the task still has its place.
  for (let index = 1; index <= 22; index++) {
    await api(page.request, "POST", "/api/docs", {
      parentId: project.id,
      title: `${word} doc ${index} ${word}`,
    })
  }
  await createTask(page.request, project, `${word} the task`)
  await searchable(page.request, `${word} the task`)
  await searchable(page.request, `${word} doc 22 ${word}`)

  await page.goto("/projects")
  await expect(page.getByRole("heading", { name: "Projects", level: 1 })).toBeVisible()
  await page.keyboard.press("Control+k")
  await palette(page).getByRole("combobox").fill(word)
  await expect(
    palette(page)
      .getByRole("group", { name: "Tasks", exact: true })
      .getByRole("option", { name: new RegExp(`${word} the task`) }),
  ).toBeVisible()
  const docs = palette(page).getByRole("group", { name: "Docs", exact: true })
  await expect(docs.getByRole("option")).toHaveCount(6)
  await docs.getByRole("option", { name: "More docs" }).click()
  await expect(page).toHaveURL(new RegExp(`/search\\?q=${word}&types=`))
  await expect(results(page).getByRole("link")).toHaveCount(20)
})

test("an installed component's results are a group of the page and hits of the palette", async ({
  page,
}) => {
  await turnOnBundled(page.request, "probe")
  const text = unique("probe note")
  await api(page.request, "POST", "/api/components/probe/notes", { text })
  await page.goto(`/search?q=${encodeURIComponent(text)}`)
  const group = page.getByRole("region", { name: "Probe notes" })
  await expect(group.getByRole("link", { name: text })).toBeVisible()

  await page.keyboard.press("Control+k")
  await palette(page).getByRole("combobox").fill(text)
  // The workspace's own results come first (other specs' tasks match "probe" too), then the
  // component's group, as on the page.
  const option = palette(page)
    // Its title typed exactly: the best match, above the component's own group.
    .getByRole("group", { name: "Best match" })
    .getByRole("option", { name: text })
  await expect(option).toBeVisible()
  await option.click()
  await expect(page).toHaveURL(/\/x\/probe\/notes\/\d+$/)
})

test("a right-to-left project name reads right in the palette", async ({ page }) => {
  const project = await createProject(page.request, "مشروع البحث")
  await page.goto("/projects")
  await expect(page.getByRole("heading", { name: "Projects", level: 1 })).toBeVisible()
  await page.keyboard.press("Control+k")
  await palette(page).getByRole("combobox").fill(project.name.split(" ")[0]!)
  const option = palette(page).getByRole("option", { name: project.name })
  await expect(option).toBeVisible()
  await expect(option.locator('[dir="auto"]').first()).toHaveText(project.name)
})

test("a custom time reads days as people write them", async ({ page }) => {
  await page.goto("/search?q=anything&time=custom")
  const from = page.getByRole("textbox", { name: "From" })
  await from.fill("yesterday")
  await from.press("Tab")
  const yesterday = new Date(Date.now() - 86_400_000)
  const iso = `${yesterday.getFullYear()}-${String(yesterday.getMonth() + 1).padStart(2, "0")}-${String(yesterday.getDate()).padStart(2, "0")}`
  await expect(page).toHaveURL(new RegExp(`from=${iso}`))
})

test("search has no serious accessibility violation, light and dark", async ({ page }) => {
  await expectAccessible(page, "/search?q=project")
  await page.evaluate(() => localStorage.setItem("audit.theme", "dark"))
  await expectAccessible(page, "/search")
})
