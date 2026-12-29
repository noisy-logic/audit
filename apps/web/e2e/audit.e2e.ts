import { expect, test, type Page } from "@playwright/test"
import { api, unique } from "./helpers.ts"

interface ProjectDetail {
  readonly id: string
  readonly slug: string
}

const createdRow = (page: Page, name: string) =>
  page.getByRole("row").filter({ hasText: "Project created" }).filter({ hasText: name })

test("the audit log lists an entry from an earlier action", async ({ page }) => {
  const name = unique("Audited project")
  const project = await api<ProjectDetail>(page.request, "POST", "/api/projects", { name })

  await page.goto("/admin/audit")
  await expect(page.getByRole("heading", { name: "Audit log", exact: true })).toBeVisible()
  // Read in words: what was done, and the project by its name (its id only in the cell's title).
  const row = page
    .getByRole("row")
    .filter({ hasText: "Project created" })
    .filter({ has: page.getByTitle(project.id) })
  await expect(row).toHaveCount(1, { timeout: 15_000 })
  await expect(row.getByTitle(project.id)).toHaveText(name)
})

test("Action filters by the words the table shows, and by an id typed as it is", async ({
  page,
}) => {
  const name = unique("Filtered project")
  await api<ProjectDetail>(page.request, "POST", "/api/projects", { name })
  await page.goto("/admin/audit")
  const action = page.getByRole("combobox", { name: "Action", exact: true })
  const rows = page.getByRole("table", { name: "Audit log" }).locator("tbody tr")

  await action.fill("Project created")
  // Each option names its id under its words.
  await page.getByRole("option", { name: /^Project created/ }).click()
  await expect(createdRow(page, name)).toHaveCount(1, { timeout: 15_000 })
  await expect(rows.filter({ hasNotText: "Project created" })).toHaveCount(0)

  // An emptied field filters no more.
  await action.fill("")
  await expect(rows.filter({ hasNotText: "Project created" }).first()).toBeVisible()

  // The id itself, as a component's own actions are known only by theirs.
  await action.fill("project.created")
  await action.press("Enter")
  await expect(createdRow(page, name)).toHaveCount(1)
  await expect(rows.filter({ hasNotText: "Project created" })).toHaveCount(0)
})
