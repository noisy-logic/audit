/**
 * Installing components through the admin page, after a plain warning, and the list saying one is
 * turned off. The places a component fills are `components.e2e.ts` and `components-places.e2e.ts`.
 *
 * `E2E_SHOTS_DIR` saves screenshots of the admin page there, light and dark, at 1440 and 390 px.
 */
import { expect, test, type Page } from "@playwright/test"
import { mkdirSync } from "node:fs"
import { join } from "node:path"
import { turnOff } from "./components-shared.ts"
import { OWNER } from "./helpers.ts"

const SHOTS = process.env.E2E_SHOTS_DIR ?? ""

/** Saves `name` light and dark at desktop and phone width, then restores the page as it was. */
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

/** A package the image ships, in the admin page's list of bundled components. */
const bundled = (page: Page, name: string) =>
  page.getByRole("listitem").filter({ has: page.getByRole("heading", { name, exact: true }) })

/** A component's row in the table of installed components. */
const installed = (page: Page, name: string) =>
  page
    .getByRole("table", { name: "Installed components" })
    .getByRole("row")
    .filter({ has: page.getByRole("cell", { name, exact: true }) })

test.describe.configure({ mode: "serial" })

test("the owner installs components through the admin page, after a plain warning", async ({
  page,
}) => {
  await page.goto("/admin/components")
  await expect(page.getByRole("heading", { name: "Components", level: 1 })).toBeVisible()
  await expect(page.getByText("No components installed")).toBeVisible()
  await expect(
    page.getByRole("region", { name: "A component runs with the server's full access" }),
  ).toBeVisible()
  await shoot(page, "admin-empty")

  const probe = bundled(page, "Probe")
  await expect(probe.getByText("Contacts other servers")).toBeVisible()
  await probe.getByRole("button", { name: "Install" }).click()
  const dialog = page.getByRole("dialog", { name: "Install Probe 1.0.0" })
  await expect(dialog.getByText("they inform you and do not restrict it")).toBeVisible()
  await expect(dialog.getByText("Keeps passwords or tokens, encrypted")).toBeVisible()
  await shoot(page, "admin-install-prompt")

  // A wrong password is refused, and says so.
  await dialog.getByLabel("Your password").fill("not the password")
  await dialog.getByRole("button", { name: "Install" }).click()
  await expect(dialog.getByText(/That did not confirm it is you/)).toBeVisible()
  await dialog.getByLabel("Your password").fill(OWNER.password)
  await dialog.getByRole("button", { name: "Install" }).click()
  await expect(dialog).toBeHidden()
  const row = installed(page, "Probe")
  await expect(row.getByText("Running")).toBeVisible()
  // At 768 px the permissions move under the description instead of squeezing it.
  const width = page.viewportSize()
  await page.setViewportSize({ width: 768, height: 900 })
  await expect(
    page.getByRole("table", { name: "Installed components" }).getByRole("columnheader"),
  ).toHaveText(["Component", "Version", "Status", "Actions"])
  await expect(row.getByText("Contacts other servers").filter({ visible: true })).toHaveCount(1)
  if (width !== null) await page.setViewportSize(width)

  await bundled(page, "Broken").getByRole("button", { name: "Install" }).click()
  const second = page.getByRole("dialog", { name: "Install Broken 1.0.0" })
  await second.getByLabel("Your password").fill(OWNER.password)
  await second.getByRole("button", { name: "Install" }).click()
  // It installed but did not start: the dialog says why, the list shows it failed.
  await expect(second.getByText(/broken on purpose/)).toBeVisible()
  await second.getByRole("button", { name: "Cancel" }).click()
  const broken = installed(page, "Broken")
  await expect(broken.getByText("Failed")).toBeVisible()
  await expect(broken.getByText(/Last error: .*broken on purpose/)).toBeVisible()
  await shoot(page, "admin-installed-and-failed")
})

test("the list says when a component is turned off", async ({ page }) => {
  await turnOff(page.request, "probe")
  await page.goto("/admin/components")
  await expect(installed(page, "Probe").getByText("Turned off")).toBeVisible()
})
