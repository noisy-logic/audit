/**
 * Installed components in the interface, end to end: the probe test component is installed through
 * the API (the admin page has its own spec, `components-store.e2e.ts`), then each place it fills
 * is used: its page and note page, the sidebar entry with its badge, its settings panels and its
 * palette command, its failure panel, and turned off while its page is open.
 *
 * `E2E_SHOTS_DIR` saves screenshots there of the probe's page, its failure and its page turned off,
 * light and dark, at 1440, 1024 and 375 px.
 */
import { expect, test, type Page } from "@playwright/test"
import { mkdirSync } from "node:fs"
import { join } from "node:path"
import { sidebarEntry, turnOff, turnOnBundled } from "./components-shared.ts"
import { api, BASE_URL, unique } from "./helpers.ts"

const SHOTS = process.env.E2E_SHOTS_DIR ?? ""

/** Saves `name` light and dark at desktop, tablet and phone width, then restores the page as it was. */
const shoot = async (page: Page, name: string) => {
  if (SHOTS === "") return
  mkdirSync(SHOTS, { recursive: true })
  const size = page.viewportSize() ?? { width: 1440, height: 900 }
  for (const [width, height] of [
    [1440, 900],
    [1024, 768],
    [375, 812],
  ] as const) {
    for (const scheme of ["light", "dark"] as const) {
      await page.setViewportSize({ width, height })
      await page.emulateMedia({ colorScheme: scheme })
      await page.waitForTimeout(150)
      await page.screenshot({ path: join(SHOTS, `${name}-${scheme}-${width}.png`), fullPage: true })
    }
  }
  await page.setViewportSize(size)
  await page.emulateMedia({ colorScheme: "light" })
}

const post = (page: Page, path: string, data?: unknown) =>
  page.request.fetch(path, { method: "POST", data: data ?? {}, headers: { origin: BASE_URL } })

test.describe.configure({ mode: "serial" })

test.beforeEach(async ({ page }) => {
  await turnOnBundled(page.request, "probe")
})

test("the probe's page, note page, badge, settings and palette work", async ({ page }) => {
  await page.goto("/")
  await sidebarEntry(page).click()
  await expect(page).toHaveURL(/\/x\/probe$/)
  await expect(page.getByRole("heading", { name: "Probe", level: 1 })).toBeVisible()
  // The host's locale and time zone reach the component.
  await expect(page.getByText(/Locale en/)).toBeVisible()
  // Its own `x:` classes are styled by its scoped stylesheet.
  await expect(page.getByTestId("probe-styled")).toHaveCSS("display", "flex")

  const text = unique("probe note")
  await page.getByLabel("New note").fill(text)
  await page.getByRole("button", { name: "Add note" }).click()
  await expect(page.getByRole("link", { name: text })).toBeVisible()
  await shoot(page, "probe-page")

  // A realtime push from its server refreshes its badge.
  const me = await api<{ id: string }>(page.request, "GET", "/api/components/probe/me")
  await post(page, `/api/components/probe/realtime/${me.id}`)
  await expect(sidebarEntry(page)).toContainText(/[1-9]/)

  // Its note page: params and query, title and breadcrumb.
  await page.getByRole("link", { name: text }).click()
  await expect(page).toHaveURL(/\/x\/probe\/notes\/\d+\?from=list$/)
  await expect(page.getByRole("heading", { name: /^Note \d+$/, level: 1 })).toBeVisible()
  await expect(page.getByText("From list")).toBeVisible()
  const crumbs = page.getByRole("navigation", { name: "Breadcrumb" })
  await expect(crumbs.getByRole("link", { name: "Probe" })).toBeVisible()
  await expect(page).toHaveTitle(/^Note \d+ · /)

  await page.goto("/settings/x/probe")
  await expect(page.getByText("Probe settings of Olivia Owner.")).toBeVisible()
  await page.goto("/admin/x/probe")
  await expect(page.getByText("Probe workspace settings work.")).toBeVisible()

  // Its page is a place of the palette.
  await page.keyboard.press("Control+k")
  const palette = page.getByRole("dialog", { name: "Search or run a command" })
  await palette.getByRole("combobox").fill("Probe")
  await palette.getByRole("option", { name: "Probe" }).first().click()
  await expect(page).toHaveURL(/\/x\/probe$/)
})

test("its project view is listed with the project's views, in the frame a board has", async ({
  page,
}) => {
  const [first, second] = await Promise.all(
    ["Probe view one", "Probe view two"].map((name) =>
      api<{ id: string; slug: string; name: string }>(page.request, "POST", "/api/projects", {
        name: unique(name),
      }),
    ),
  )
  await page.goto(`/p/${first!.slug}/board`)
  const views = page.getByRole("navigation", { name: "Project views" })
  const listed = views.getByRole("link", { name: "Probe view", exact: true })
  await expect(listed).toHaveAttribute("href", `/p/${first!.slug}/x/probe/notes`)
  // Among the project's own views, before Settings.
  const names = await views.getByRole("link").allTextContents()
  expect(names.indexOf("Probe view")).toBeGreaterThan(names.indexOf("List"))
  expect(names.indexOf("Probe view")).toBeLessThan(names.indexOf("Settings"))
  await expect(listed.locator("svg")).toHaveCount(1)
  await expect(listed).not.toHaveAttribute("aria-current", "page")

  await listed.click()
  await expect(page).toHaveURL(new RegExp(`/p/${first!.slug}/x/probe/notes$`))
  await expect(listed).toHaveAttribute("aria-current", "page")
  await expect(page.getByText(`Probe view of ${first!.slug}, count 0`)).toBeVisible()
  await expect(page).toHaveTitle(new RegExp(`^Probe view · ${first!.name}`))
  const crumbs = page.getByRole("navigation", { name: "Breadcrumb", exact: true })
  await expect(crumbs.getByRole("link", { name: "Projects" })).toBeVisible()
  await expect(crumbs.getByRole("link", { name: first!.name })).toHaveAttribute(
    "href",
    `/p/${first!.slug}/board`,
  )
  await expect(crumbs).toContainText("Probe view")
  await page.getByRole("button", { name: "Count up" }).click()
  await expect(page).toHaveURL(/\?count=1$/)

  // Switching project keeps the same view.
  await crumbs.getByRole("button", { name: "Switch project" }).click()
  await page.getByRole("link", { name: second!.name, exact: true }).click()
  await expect(page).toHaveURL(new RegExp(`/p/${second!.slug}/x/probe/notes$`))
  await expect(page.getByText(`Probe view of ${second!.slug}, count 0`)).toBeVisible()
  await expect(views.getByRole("link", { name: "Probe view", exact: true })).toHaveAttribute(
    "aria-current",
    "page",
  )

  // On a phone, the project's navigation behind More lists it too.
  await page.setViewportSize({ width: 375, height: 812 })
  await page
    .getByRole("navigation", { name: "Primary", exact: true })
    .getByRole("button", { name: "More", exact: true })
    .click()
  const drawer = page.getByRole("dialog")
  const phoneViews = drawer.getByRole("navigation", { name: "Project views" })
  await expect(phoneViews.getByRole("link", { name: "Probe view", exact: true })).toHaveAttribute(
    "aria-current",
    "page",
  )
  await phoneViews.getByRole("link", { name: "Board", exact: true }).click()
  await expect(page).toHaveURL(new RegExp(`/p/${second!.slug}/board$`))
})

test("a component that throws shows a readable failure with a retry", async ({ page }) => {
  await page.goto("/x/probe?explode=1")
  const failure = page.getByRole("alert").filter({ hasText: "Probe could not load" })
  await expect(failure.getByText("The probe exploded on purpose")).toBeVisible()
  await expect(failure.getByRole("button", { name: "Try again" })).toBeVisible()
  await shoot(page, "probe-failure")
  // The rest of the app is still there.
  await expect(sidebarEntry(page)).toBeVisible()
})

test("turned off while its page is open, it says so, and its places are gone", async ({ page }) => {
  await page.goto("/x/probe")
  await expect(page.getByRole("heading", { name: "Probe", level: 1 })).toBeVisible()
  await turnOff(page.request, "probe")
  await expect(page.getByText("Probe was turned off")).toBeVisible()
  await shoot(page, "probe-off")
  await expect(sidebarEntry(page)).toBeHidden()

  await page.goto("/settings/x/probe")
  await expect(page.getByText("No such settings").first()).toBeVisible()
})
