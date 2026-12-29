/**
 * The component store on the admin's Components page: the owner installs the probe test component
 * (and one that fails to start) after a plain warning, confirming it is them; the list says what
 * each does and may do; turned off it says so; purging says what is deleted. The probe is removed
 * first when an earlier spec installed it; the workspace's setup chose no component.
 *
 * `E2E_SHOTS_DIR` saves screenshots of the page there, light and dark, at 1440 and 390 px.
 */
import { expect, test, type Page } from "@playwright/test"
import { mkdirSync } from "node:fs"
import { join } from "node:path"
import { removeBundled } from "./components-shared.ts"
import { BASE_URL, OWNER } from "./helpers.ts"

const SHOTS = process.env.E2E_SHOTS_DIR ?? ""

const shoot = async (page: Page, name: string) => {
  if (SHOTS === "") return
  mkdirSync(SHOTS, { recursive: true })
  const size = page.viewportSize() ?? { width: 1440, height: 900 }
  for (const width of [1440, 390]) {
    for (const scheme of ["light", "dark"] as const) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 })
      await page.emulateMedia({ colorScheme: scheme })
      await page.waitForTimeout(150)
      await page.screenshot({ path: join(SHOTS, `${name}-${scheme}-${width}.png`), fullPage: true })
    }
  }
  await page.setViewportSize(size)
  await page.emulateMedia({ colorScheme: "light" })
}

/** A package the image ships, in the list of components that come with the server. */
const bundled = (page: Page, name: string) =>
  page.getByRole("listitem").filter({ has: page.getByRole("heading", { name, exact: true }) })

/** A component's row in the table of installed components. */
const installed = (page: Page, name: string) =>
  page
    .getByRole("table", { name: "Installed components" })
    .getByRole("row")
    .filter({ hasText: name })

/** Answers "Confirm it is you" with `password`. */
const confirmIdentity = async (page: Page, password: string) => {
  const dialog = page.getByRole("dialog", { name: "Confirm it is you" })
  await dialog.getByRole("textbox", { name: "Password", exact: true }).fill(password)
  await dialog.getByRole("button", { name: "Confirm", exact: true }).click()
  return dialog
}

test.describe.configure({ mode: "serial" })

test("the owner installs components through the page, after a plain warning", async ({ page }) => {
  // Earlier specs (a11y, components-places) install the probe through the API.
  await removeBundled(page.request, "probe")
  await page.goto("/admin/components")
  await expect(page.getByRole("heading", { name: "Components", level: 1 })).toBeVisible()
  await expect(
    page.getByRole("region", { name: "A component runs with the server's full access" }),
  ).toBeVisible()
  await shoot(page, "store-empty")

  const probe = bundled(page, "Probe")
  await expect(probe.getByText("Contact other servers")).toBeVisible()
  // Others may be on already, turned on by an earlier spec.
  await expect(installed(page, "Probe")).toHaveCount(0)
  await probe.getByRole("button", { name: "Install" }).click()
  const dialog = page.getByRole("dialog", { name: "Install Probe 1.0.0" })
  await expect(
    dialog.getByText("the others describe what the component says it does"),
  ).toBeVisible()
  await expect(dialog.getByText("Keep secrets")).toBeVisible()
  await expect(dialog.getByRole("heading", { name: "What it adds" })).toBeVisible()
  await shoot(page, "store-install-prompt")

  // A wrong password is refused at the field; the right one installs.
  await dialog.getByRole("button", { name: "Install", exact: true }).click()
  const confirm = await confirmIdentity(page, "not the password")
  await expect(confirm.getByText("That did not work. Check it and try again.")).toBeVisible()
  await confirmIdentity(page, OWNER.password)
  await expect(dialog).toBeHidden()
  const row = installed(page, "Probe")
  await expect(row.getByText("Running")).toBeVisible()
  await expect(row.getByRole("switch", { name: "Probe" })).toHaveAttribute("aria-checked", "true")

  // At 768 px, beside the sidebar, the table is too narrow for its columns: each component is one
  // item of a list instead, its description and permissions whole, its switch and menu at hand.
  const width = page.viewportSize()
  await page.setViewportSize({ width: 768, height: 900 })
  await expect(page.getByRole("table", { name: "Installed components" })).toHaveCount(0)
  const item = page
    .getByRole("listitem")
    .filter({ hasText: "Contact other servers" })
    .filter({
      has: page.getByRole("switch", { name: "Probe" }),
    })
  await expect(item.getByText("Contact other servers").filter({ visible: true })).toHaveCount(1)
  if (width !== null) await page.setViewportSize(width)
  await expect(row.getByText("Running")).toBeVisible()

  await bundled(page, "Broken").getByRole("button", { name: "Install" }).click()
  const second = page.getByRole("dialog", { name: "Install Broken 1.0.0" })
  await second.getByRole("button", { name: "Install", exact: true }).click()
  // A fresh proof was given a moment ago; the server may still ask again.
  const asked = page.getByRole("dialog", { name: "Confirm it is you" })
  const why = second.getByText(/broken on purpose/)
  await expect(asked.or(why)).toBeVisible()
  if (await asked.isVisible()) await confirmIdentity(page, OWNER.password)
  // It installed but did not start: the dialog says why, the list shows it failed.
  await expect(second.getByText(/broken on purpose/)).toBeVisible()
  await second.getByRole("button", { name: "Cancel" }).click()
  const broken = installed(page, "Broken")
  await expect(broken.getByText("Failed")).toBeVisible()
  await expect(broken.getByText(/Last error: .*broken on purpose/)).toBeVisible()
  await shoot(page, "store-installed-and-failed")
})

test("turned off elsewhere, the page says so; purging names what goes", async ({ page }) => {
  const off = await page.request.fetch("/api/admin/components/probe/disable", {
    method: "POST",
    headers: { origin: BASE_URL },
  })
  expect(off.ok()).toBe(true)
  await page.goto("/admin/components")
  await expect(installed(page, "Probe").getByText("Turned off")).toBeVisible()
  await installed(page, "Broken").getByRole("button", { name: "More actions for Broken" }).click()
  await page.getByRole("menuitem", { name: "Purge data" }).click()
  const purge = page.getByRole("alertdialog", { name: "Purge Broken?" })
  await expect(purge.getByText(/its tables, its stored settings and secrets/)).toBeVisible()
  await purge.getByRole("button", { name: "Cancel" }).click()

  // Its durable events: none waits, none failed.
  await installed(page, "Probe").getByRole("button", { name: "More actions for Probe" }).click()
  await page.getByRole("menuitem", { name: "Events" }).click()
  const events = page.getByRole("dialog", { name: "Events of Probe" })
  await expect(events.getByText("Nothing waits to be handled.")).toBeVisible()
  await expect(events.getByText("No failed events")).toBeVisible()
  await events.getByRole("button", { name: "Done" }).click()
  await expect(events).toBeHidden()
})
