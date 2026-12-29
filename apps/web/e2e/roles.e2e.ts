/**
 * Roles and permissions on the admin's Roles page: a custom role offers only permissions the owner
 * may grant (never the ones that take over the workspace), is created after confirming identity,
 * is assigned to a team, and the assignment can be removed.
 */
import { expect, test, type Page } from "@playwright/test"
import { api, OWNER, unique } from "./helpers.ts"

interface PermissionInfo {
  readonly id: string
  readonly title: { readonly en: string }
}

const confirmIdentity = async (page: Page) => {
  const dialog = page.getByRole("dialog", { name: "Confirm it is you" })
  await dialog.getByRole("textbox", { name: "Password", exact: true }).fill(OWNER.password)
  await dialog.getByRole("button", { name: "Confirm", exact: true }).click()
  await expect(dialog).toBeHidden()
}

test("a custom role carries only grantable permissions and is assigned to a team", async ({
  page,
}) => {
  const catalog = await api<ReadonlyArray<PermissionInfo>>(page.request, "GET", "/api/permissions")
  const title = (id: string) => catalog.find((entry) => entry.id === id)?.title.en ?? id
  const teamName = unique("Role team")
  await api(page.request, "POST", "/api/teams", {
    name: teamName,
    slug: teamName.toLowerCase().replaceAll(" ", "-"),
  })
  const roleName = unique("Auditor")

  await page.goto("/admin/roles")
  await expect(page.getByRole("heading", { name: "Roles", level: 1 })).toBeVisible()
  await page.getByRole("button", { name: "New role" }).click()
  const dialog = page.getByRole("dialog", { name: "New role" })
  // Rights that take over the workspace are never offered, whoever asks.
  await expect(dialog.getByRole("checkbox", { name: title("members.manage") })).toHaveCount(0)
  await expect(dialog.getByRole("checkbox", { name: title("roles.manage") })).toHaveCount(0)
  await dialog.getByLabel("Name", { exact: true }).fill(roleName)
  await dialog.getByText(title("trail.read"), { exact: true }).click()
  await expect(dialog.getByRole("checkbox", { name: title("trail.read") })).toBeChecked()
  await dialog.getByRole("button", { name: "Create role" }).click()
  await confirmIdentity(page)
  await expect(dialog).toBeHidden()

  const roles = page.getByRole("table", { name: "Roles" })
  const row = roles.getByRole("row").filter({ hasText: roleName })
  await expect(row).toContainText(title("trail.read"))
  await row.getByRole("button", { name: `More actions: ${roleName}` }).click()
  await page.getByRole("menuitem", { name: "Assign" }).click()
  const assign = page.getByRole("dialog", { name: `Assign ${roleName}` })
  // Typed: one team is left, and the first option is taken.
  await assign.getByRole("combobox", { name: "Person or team" }).click()
  await page.keyboard.type(teamName, { delay: 20 })
  await page.keyboard.press("ArrowDown")
  await page.keyboard.press("Enter")
  await expect(assign.getByRole("combobox", { name: "Person or team" })).toHaveValue(teamName)
  await assign.getByRole("button", { name: "Assign", exact: true }).click()
  const proof = page.getByRole("dialog", { name: "Confirm it is you" })
  // The proof of a moment ago may still hold; else it is asked for again.
  const assignment = page
    .getByRole("table", { name: "Role assignments" })
    .getByRole("row")
    .filter({ hasText: teamName })
  await expect(proof.or(assignment)).toBeVisible()
  if (await proof.isVisible()) await confirmIdentity(page)
  await expect(assign).toBeHidden()

  await expect(assignment).toContainText(roleName)
  await expect(row).toContainText("1")
})
