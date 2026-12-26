/**
 * Components end to end: the owner installs the probe test component (and one that fails to start)
 * through the admin page, then uses each place the probe adds: its page and note page, the
 * sidebar entry with its badge, its settings panels, the palette and the search page, its
 * notification, its slash command and doc block, and its failure panel. Turned off, everything is
 * gone and the doc keeps its fence.
 *
 * `E2E_SHOTS_DIR` saves screenshots of the admin page and the probe's page there, light and dark,
 * at 1440 and 390 px.
 */
import { expect, test, type Page } from "@playwright/test"
import { mkdirSync } from "node:fs"
import { join } from "node:path"
import { api, BASE_URL, OWNER, randomProjectKey, unique } from "./helpers.ts"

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

const post = (page: Page, path: string, data?: unknown) =>
  page.request.fetch(path, { method: "POST", data: data ?? {}, headers: { origin: BASE_URL } })

const sidebarEntry = (page: Page) =>
  page
    .getByRole("navigation", { name: "Primary", exact: true })
    .getByRole("link", { name: "Probe", exact: true })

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

test("the probe's page, note page, badge, settings, palette and search results work", async ({
  page,
}) => {
  await page.goto("/")
  await sidebarEntry(page).click()
  await expect(page).toHaveURL(/\/x\/probe$/)
  await expect(page.getByRole("heading", { name: "Probe", level: 1 })).toBeVisible()
  // The host's locale and time zone reach the component.
  await expect(page.getByText(/Locale en/)).toBeVisible()
  // Its own `x:` classes are styled by its scoped stylesheet; the kit's button by the app.
  const styled = page.getByTestId("probe-styled")
  await expect(styled).toHaveCSS("display", "flex")
  await expect(page.locator(".x\\:flex").first()).toBeVisible()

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
  await expect(page.getByRole("heading", { name: /^Note \d+$/ })).toBeVisible()
  await expect(page.getByText("From list")).toBeVisible()
  const crumbs = page.getByRole("navigation", { name: "Breadcrumb" })
  await expect(crumbs.getByRole("link", { name: "Probe" })).toBeVisible()
  await expect(page).toHaveTitle(/^Note · /)

  await page.goto("/settings/x/probe")
  await expect(page.getByText("Probe settings of Olivia Owner.")).toBeVisible()
  await page.goto("/admin/x/probe")
  await expect(page.getByText("Probe workspace settings work.")).toBeVisible()

  await page.goto(`/search?q=${encodeURIComponent(text)}`)
  const group = page.getByRole("region", { name: "Probe notes" })
  await expect(group.getByRole("link", { name: text })).toBeVisible()

  await page.keyboard.press("Control+k")
  const palette = page.getByRole("dialog", { name: "Command palette" })
  await palette.getByRole("combobox").fill(text)
  await expect(palette.getByRole("option", { name: text })).toHaveAttribute("aria-selected", "true")
  await palette.getByRole("combobox").press("Enter")
  await expect(page).toHaveURL(/\/x\/probe\/notes\/\d+$/)
})

test("its notification opens its page", async ({ page }) => {
  await page.goto("/x/probe")
  await page.getByRole("button", { name: "Notify me" }).click()
  await page.goto("/inbox")
  await page.getByRole("link", { name: "Probe · Probe says hello" }).first().click()
  await expect(page).toHaveURL(/\/x\/probe\/notes\/1$/)
})

test("a component that throws shows a readable failure with a retry", async ({ page }) => {
  await page.goto("/x/probe?explode=1")
  const failure = page.getByRole("alert").filter({ hasText: "Probe could not load" })
  await expect(failure.getByText("The probe exploded on purpose")).toBeVisible()
  await expect(failure.getByRole("button", { name: "Try again" })).toBeVisible()
  // The rest of the app is still there.
  await expect(sidebarEntry(page)).toBeVisible()
})

test("its slash command inserts its block; turned off, everything is gone and the doc intact", async ({
  page,
}) => {
  const key = randomProjectKey()
  const project = await api<{ id: string }>(page.request, "POST", "/api/projects", {
    key,
    name: unique("Components project"),
  })
  const doc = await api<{ id: string }>(page.request, "POST", "/api/docs", {
    parentId: project.id,
    title: unique("Probe blocks"),
  })
  await page.goto(`/p/${key}/docs/${doc.id}`)
  const editor = page.locator(".ProseMirror.rich-text").first()
  await expect(editor).toHaveAttribute("contenteditable", "true")
  await editor.click()
  await page.keyboard.type("/probe", { delay: 20 })
  await page.getByRole("option", { name: "Probe note", exact: true }).click()
  const block = page.getByTestId("probe-block")
  await expect(block).toContainText("Probe block: hello from the probe")
  await block.getByRole("button", { name: "Shout" }).click()
  await expect(editor.locator("pre").first()).toContainText("hello from the probe!")
  await expect(block).toContainText("hello from the probe!")
  await expect
    .poll(async () => (await page.request.get(`/api/docs/${doc.id}/export/md`)).text(), {
      timeout: 15_000,
    })
    .toContain("```probe.note\nhello from the probe!\n```")

  // Turned off while the doc is open: the block shows its source; nothing else changes.
  await post(page, "/api/admin/components/probe/disable")
  await expect(block).toBeHidden()
  await expect(editor.locator("pre")).toContainText("hello from the probe!")
  await expect(sidebarEntry(page)).toBeHidden()
  expect(await (await page.request.get(`/api/docs/${doc.id}/export/md`)).text()).toContain(
    "```probe.note\nhello from the probe!\n```",
  )
})

test("turned off while its page is open, it says so, and its places are gone", async ({ page }) => {
  const enable = await post(page, "/api/admin/components/probe/enable", {
    password: OWNER.password,
  })
  expect(enable.ok()).toBe(true)
  await page.goto("/x/probe")
  await expect(page.getByRole("heading", { name: "Probe", level: 1 })).toBeVisible()
  await post(page, "/api/admin/components/probe/disable")
  await expect(page.getByText("Probe was turned off")).toBeVisible()
  await expect(sidebarEntry(page)).toBeHidden()

  await page.goto("/settings/x/probe")
  await expect(page.getByText("No such settings")).toBeVisible()
  await page.goto("/search?q=probe")
  await expect(page.getByRole("region", { name: "Probe notes" })).toBeHidden()
  await page.goto("/admin/components")
  await expect(installed(page, "Probe").getByText("Turned off")).toBeVisible()
})
