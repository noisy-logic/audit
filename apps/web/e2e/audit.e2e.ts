import { expect, test } from "@playwright/test"
import { api, unique } from "./helpers.ts"

interface ProjectDetail {
  readonly id: string
  readonly slug: string
}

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
