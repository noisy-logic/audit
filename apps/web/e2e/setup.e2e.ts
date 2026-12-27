import { expect, test } from "@playwright/test"
import { OWNER, OWNER_STATE, SETUP_TOKEN, WORKSPACE_NAME, signIn } from "./helpers.ts"

test("first-run setup creates the workspace and signs the owner in", async ({ page }) => {
  await page.goto(`/setup?token=${encodeURIComponent(SETUP_TOKEN)}`)
  await page.getByLabel("Workspace name", { exact: true }).fill(WORKSPACE_NAME)
  await page.getByLabel("Your name", { exact: true }).fill(OWNER.name)
  await page.getByLabel("Email", { exact: true }).fill(OWNER.email)
  await page.getByLabel("Password", { exact: true }).fill(OWNER.password)
  // The official components are offered, none chosen, and can wait.
  await expect(page.getByText("you can turn them on later", { exact: false })).toBeVisible()
  const offered = page.getByRole("group", { name: "Components" }).getByRole("checkbox")
  expect(await offered.count()).toBeGreaterThan(0)
  for (const box of await offered.all()) await expect(box).not.toBeChecked()
  await page.getByRole("button", { name: "Create workspace", exact: true }).click()

  // The app opens on home.
  await expect(page).toHaveURL(/^https?:\/\/[^/]+\/$/)
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible()
  await page.context().storageState({ path: OWNER_STATE })
})

test("the owner can sign in again with email and password", async ({ browser }) => {
  const context = await browser.newContext()
  const page = await context.newPage()
  await signIn(page, OWNER.email, OWNER.password)
  await expect(page.locator("main").first()).toBeVisible()
  await context.close()
})
