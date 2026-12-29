/**
 * A project's settings: renaming shows the new address and says the old one keeps working, which
 * it does; a label is added; deleting asks for the project's name.
 */
import { expect, test } from "@playwright/test"
import { api, unique } from "./helpers.ts"

test("renaming shows the new address and the old one still leads to the project", async ({
  page,
}) => {
  const project = await api<{ id: string; slug: string }>(page.request, "POST", "/api/projects", {
    name: unique("Settings project"),
  })
  const newName = unique("Renamed project")
  const newSlug = newName.toLowerCase().replaceAll(" ", "-")

  await page.goto(`/p/${project.slug}/settings`)
  await expect(page.getByRole("heading", { name: "Project settings", level: 1 })).toBeVisible()
  const name = page.getByLabel("Project name", { exact: true })
  await name.fill(newName)
  await expect(
    page.getByText(
      `New address: /p/${newSlug}. The old address /p/${project.slug} keeps working and leads here.`,
    ),
  ).toBeVisible()
  await page.getByRole("button", { name: "Rename", exact: true }).click()
  await expect(page).toHaveURL(new RegExp(`/p/${newSlug}/settings$`))

  await page.goto(`/p/${project.slug}/board`)
  await expect(page).toHaveURL(new RegExp(`/p/${newSlug}/board$`))
})

test("a label is added, and deleting asks for the project's name", async ({ page }) => {
  const projectName = unique("Doomed project")
  const project = await api<{ id: string; slug: string }>(page.request, "POST", "/api/projects", {
    name: projectName,
  })
  await page.goto(`/p/${project.slug}/settings`)
  await page.getByRole("button", { name: "Add label" }).click()
  await expect(page.getByLabel("Label name").first()).toHaveValue("New label")

  await page.getByRole("button", { name: "Delete", exact: true }).click()
  const dialog = page.getByRole("alertdialog", { name: `Delete ${projectName}?` })
  const confirm = dialog.getByRole("button", { name: "Delete project" })
  await expect(confirm).toBeDisabled()
  await dialog.getByRole("textbox").fill(projectName)
  await confirm.click()
  await expect(page).toHaveURL(/\/projects$/)
  await expect(page.getByRole("link", { name: projectName })).toHaveCount(0)
})
