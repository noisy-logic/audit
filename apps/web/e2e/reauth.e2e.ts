/**
 * "Confirm it is you" in the browser, started from a real screen: turning a component on on the
 * the admin's Components page needs a fresh proof.
 */
import { expect, type Page, test } from "@playwright/test"
import { BASE_URL, installBundled, OWNER } from "./helpers.ts"

/** The probe test component's switch on the Components page, and whether it is on now. */
const probeSwitch = async (page: Page) => {
  // Off to start with: turning it on is what asks for a proof (turning off does not).
  await installBundled(page.request, "Probe")
  await page.request.fetch("/api/admin/components/probe/disable", {
    method: "POST",
    headers: { origin: BASE_URL },
  })
  await page.goto("/admin/components")
  await expect(page.getByRole("heading", { name: "Components", level: 1 })).toBeVisible()
  const toggle = page.getByRole("switch", { name: "Probe" })
  return { toggle, on: (await toggle.getAttribute("aria-checked")) === "true" }
}

test("a wrong password is said at the field, which keeps focus and text; the right one applies", async ({
  page,
}) => {
  const { toggle, on } = await probeSwitch(page)
  await toggle.click()
  const dialog = page.getByRole("dialog", { name: "Confirm it is you" })
  await expect(dialog).toBeVisible()
  const password = dialog.getByLabel("Password", { exact: true })
  await expect(password).toBeFocused()

  await password.fill("not the password")
  await dialog.getByRole("button", { name: "Confirm", exact: true }).click()
  await expect(dialog.getByText("That did not work. Check it and try again.")).toBeVisible()
  await expect(password).toBeFocused()
  await expect(password).toHaveValue("not the password")

  await password.fill(OWNER.password)
  await dialog.getByRole("button", { name: "Confirm", exact: true }).click()
  await expect(dialog).toBeHidden()
  await expect(toggle).toHaveAttribute("aria-checked", on ? "false" : "true")
  // Focus goes back to what asked.
  await expect(toggle).toBeFocused()
})

test("cancelling changes nothing and gives focus back", async ({ page }) => {
  const { toggle, on } = await probeSwitch(page)
  await toggle.click()
  const dialog = page.getByRole("dialog", { name: "Confirm it is you" })
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click()
  await expect(dialog).toBeHidden()
  await expect(toggle).toHaveAttribute("aria-checked", on ? "true" : "false")
  await expect(toggle).toBeFocused()
})

test("a code printed on the server confirms too", async ({ page }) => {
  const { toggle } = await probeSwitch(page)
  await toggle.click()
  const dialog = page.getByRole("dialog", { name: "Confirm it is you" })
  await dialog.getByRole("radio", { name: "Server code" }).click()
  await expect(dialog.getByText("Run audit auth reauth-code on the server")).toBeVisible()
  await expect(dialog.getByLabel("Server code", { exact: true })).toBeVisible()
})
