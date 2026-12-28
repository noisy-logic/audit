import { expect, test, type Page } from "@playwright/test"
import { BASE_URL, OWNER_STATE, api, unique } from "./helpers.ts"

/**
 * Cross-references as a person meets them in the docs workspace: backlinks and outgoing links,
 * previews, moved and deleted targets, task embeds, template headings, versions and search.
 * Each test drives the UI; the API only sets up the docs it needs.
 */
test.use({ storageState: OWNER_STATE })

interface ProjectDetail {
  readonly id: string
  readonly slug: string
}
interface CreatedDoc {
  readonly id: string
  readonly title: string
}
interface Board {
  readonly id: string
}
interface CreatedTask {
  readonly id: string
  readonly ref: string
  readonly number: number
}
interface DocAnchor {
  readonly text: string
}
interface Backlink {
  readonly sourceId: string
}

const createProject = (page: Page) =>
  api<ProjectDetail>(page.request, "POST", "/api/projects", {
    name: unique("Cross-reference project"),
  })

const createDoc = (page: Page, parentId: string, title: string) =>
  api<CreatedDoc>(page.request, "POST", "/api/docs", { parentId, title })

/** A doc made from Markdown; `[[Title]]` links resolve to the docs with those titles. */
const importDoc = (page: Page, parentId: string, title: string, markdown: string) =>
  api<CreatedDoc>(page.request, "POST", "/api/docs/import", { parentId, title, markdown })

const backlinksOf = (page: Page, id: string) =>
  api<ReadonlyArray<Backlink>>(page.request, "GET", `/api/entities/${id}/backlinks`)

/** Opens one of the side pane's views (Backlinks, Links, History…). */
const openPanel = async (page: Page, name: string) => {
  await page.getByRole("tab", { name, exact: true }).click()
}

test("backlinks and outgoing links list each other, and hovering a link previews its target", async ({
  page,
}) => {
  const project = await createProject(page)
  const target = await importDoc(
    page,
    project.id,
    unique("Backlink target"),
    "Preview body of the target.",
  )
  const source = await importDoc(
    page,
    project.id,
    unique("Backlink source"),
    `Read [[${target.title}]] first.`,
  )

  await page.goto(`/p/${project.slug}/docs/${source.id}`)
  const chip = page.locator(".ProseMirror").first().locator("a[data-link-chip]").first()
  await expect(chip).toHaveText(target.title)
  await chip.hover()
  await expect(page.getByText("Preview body of the target.")).toBeVisible()

  await openPanel(page, "Links")
  const outgoing = page.getByRole("tabpanel", { name: "Links" })
  await expect(outgoing.getByRole("link", { name: target.title })).toBeVisible()

  await page.goto(`/p/${project.slug}/docs/${target.id}`)
  await openPanel(page, "Backlinks")
  const linked = page.getByRole("region", { name: "Linked mentions" })
  await expect(linked.getByRole("link", { name: source.title })).toBeVisible()
})

test("a moved target keeps its links; a deleted one leaves its text without a link", async ({
  page,
}) => {
  const project = await createProject(page)
  const folder = await api<CreatedDoc>(page.request, "POST", "/api/folders", {
    parentId: project.id,
    title: unique("Folder"),
  })
  const target = await createDoc(page, project.id, unique("Moving target"))
  const source = await importDoc(
    page,
    project.id,
    unique("Moving source"),
    `See [[${target.title}]].`,
  )
  await api(page.request, "POST", `/api/docs/${target.id}/move`, { parentId: folder.id })

  await page.goto(`/p/${project.slug}/docs/${source.id}`)
  const editor = page.locator(".ProseMirror").first()
  const chip = editor.locator("a[data-link-chip]").first()
  await expect(chip).toHaveText(target.title)
  await chip.click()
  await expect(page).toHaveURL(new RegExp(`/p/${project.slug}/docs/${target.id}$`))

  const deleted = await page.request.post(`/api/docs/${target.id}/delete`, {
    data: {},
    headers: { origin: BASE_URL },
  })
  expect(deleted.ok()).toBe(true)
  await page.goto(`/p/${project.slug}/docs/${source.id}`)
  await expect(editor.locator("[data-link-chip]").first()).toHaveText("Deleted item")
  await expect(editor.locator("a[data-link-chip]")).toHaveCount(0)
})

test("a task embedded from the slash menu shows as a card that opens the task", async ({
  page,
}) => {
  const project = await createProject(page)
  const [board] = await api<ReadonlyArray<Board>>(
    page.request,
    "GET",
    `/api/projects/${project.id}/boards`,
  )
  if (board === undefined) throw new Error("project has no board")
  const taskTitle = unique("Embedded task")
  const task = await api<CreatedTask>(page.request, "POST", `/api/boards/${board.id}/tasks`, {
    title: taskTitle,
  })
  const doc = await createDoc(page, project.id, unique("Doc with a task"))

  await page.goto(`/p/${project.slug}/docs/${doc.id}`)
  const editor = page.locator(".ProseMirror").first()
  await expect(editor).toHaveAttribute("contenteditable", "true")
  await editor.click()
  await page.keyboard.type("/ticket")
  await page.keyboard.press("Enter")
  // The command opens the embed picker, which finds the task by its reference.
  await page.keyboard.type(task.ref)
  await page
    .getByRole("option", { name: new RegExp(taskTitle) })
    .first()
    .click()

  const card = editor
    .locator("[data-block-card]")
    .getByRole("link", { name: taskTitle, exact: true })
  await expect(card).toBeVisible()
  // Inside its own project the card names the task by its number.
  await expect(editor.locator("[data-block-card]")).toContainText(`#${task.number}`)
  await card.click()
  await expect(page).toHaveURL(new RegExp(`/p/${project.slug}/t/${task.number}$`))
})

test("a heading of a doc made from a template is offered as a link target", async ({ page }) => {
  const project = await createProject(page)
  const fromTemplate = await createDoc(page, project.id, unique("Templated meeting"))
  const source = await createDoc(page, project.id, unique("Template linker"))

  await page.goto(`/p/${project.slug}/docs/${fromTemplate.id}?template=meeting-notes`)
  await expect(
    page.locator(".ProseMirror").first().getByRole("heading", { name: "Agenda" }),
  ).toBeVisible()
  await expect
    .poll(
      async () =>
        (
          await api<ReadonlyArray<DocAnchor>>(
            page.request,
            "GET",
            `/api/docs/${fromTemplate.id}/anchors`,
          )
        ).map((anchor) => anchor.text),
      { timeout: 20_000 },
    )
    .toContain("Agenda")

  await page.goto(`/p/${project.slug}/docs/${source.id}`)
  const editor = page.locator(".ProseMirror").first()
  await editor.click()
  await page.keyboard.type(`[[${fromTemplate.title}#Agen`)
  await page
    .getByRole("listbox", { name: "Link", exact: true })
    .getByRole("option", { name: /Agenda/ })
    .first()
    .click()
  await expect(editor.locator("a[data-link-chip]").first()).toHaveText(
    `${fromTemplate.title} › Agenda`,
  )
})

test("restoring a version brings its links back to the target's backlinks", async ({ page }) => {
  const project = await createProject(page)
  const target = await createDoc(page, project.id, unique("Versioned target"))
  const source = await importDoc(
    page,
    project.id,
    unique("Versioned source"),
    `Points at [[${target.title}]].`,
  )
  await api(page.request, "POST", `/api/docs/${source.id}/versions`, { label: "With the link" })

  // Remove the link by editing the doc.
  await page.goto(`/p/${project.slug}/docs/${source.id}`)
  const editor = page.locator(".ProseMirror").first()
  await expect(editor.locator("a[data-link-chip]").first()).toBeVisible()
  await expect(editor).toHaveAttribute("contenteditable", "true")
  // At the line's start, away from the link, which a click would follow.
  await editor.click({ position: { x: 2, y: 4 } })
  await page.keyboard.press("ControlOrMeta+a")
  await page.keyboard.press("Backspace")
  await page.keyboard.type("No links any more")
  await expect
    .poll(async () => (await backlinksOf(page, target.id)).length, { timeout: 20_000 })
    .toBe(0)

  // Restore the named version from the panel.
  await openPanel(page, "History")
  await page.getByRole("button", { name: /With the link/ }).click()
  await page.getByRole("button", { name: "Restore this version" }).click()
  await page.getByRole("button", { name: "Restore", exact: true }).click()
  await expect(editor.locator("a[data-link-chip]").first()).toHaveText(target.title, {
    timeout: 20_000,
  })

  await page.goto(`/p/${project.slug}/docs/${target.id}`)
  await openPanel(page, "Backlinks")
  await expect(
    page.getByRole("region", { name: "Linked mentions" }).getByRole("link", { name: source.title }),
  ).toBeVisible()
})

test("search finds a doc by its words and by its tag, and opens it", async ({ page }) => {
  const project = await createProject(page)
  const word = `zq${Date.now().toString(36)}`
  const tag = `xref${Date.now().toString(36)}`
  const doc = await importDoc(
    page,
    project.id,
    unique("Searchable doc"),
    `The ${word} appears here. #${tag}`,
  )

  await page.goto(`/search?q=${word}`)
  await expect(page.getByRole("link", { name: doc.title }).first()).toBeVisible({
    timeout: 20_000,
  })

  await page.goto(`/search?q=${encodeURIComponent(`tag:${tag}`)}`)
  const hit = page.getByRole("link", { name: doc.title }).first()
  await expect(hit).toBeVisible({ timeout: 20_000 })
  await hit.click()
  await expect(page).toHaveURL(new RegExp(`/docs/${doc.id}`))
})
