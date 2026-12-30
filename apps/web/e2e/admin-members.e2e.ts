import { expect, test } from "@playwright/test"
import { newMember, OWNER } from "./helpers.ts"

test("an owner changes a member's role from their row's menu, after confirming it is them", async ({
  page,
  browser,
}) => {
  const member = await newMember(page, browser, "Role change")
  await member.context.close()
  await page.goto("/admin/members")
  const row = page.getByRole("row").filter({ hasText: member.name })
  await expect(row).toContainText("Member")

  await page.getByRole("button", { name: `More actions: ${member.name}`, exact: true }).click()
  await page.getByRole("menuitem", { name: "Change role", exact: true }).click()
  await expect(page.getByRole("menuitemradio", { name: "Member", exact: true })).toBeChecked()
  await page.getByRole("menuitemradio", { name: "Guest", exact: true }).click()

  const dialog = page.getByRole("dialog", { name: "Confirm it is you" })
  await dialog.getByRole("textbox", { name: "Password", exact: true }).fill(OWNER.password)
  await dialog.getByRole("button", { name: "Confirm", exact: true }).click()
  await expect(dialog).toBeHidden()
  await expect(row).toContainText("Guest")

  await page.getByRole("button", { name: `More actions: ${member.name}`, exact: true }).click()
  await page.getByRole("menuitem", { name: "Change role", exact: true }).click()
  await expect(page.getByRole("menuitemradio", { name: "Guest", exact: true })).toBeChecked()
})
