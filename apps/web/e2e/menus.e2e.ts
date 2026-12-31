import { expect, test, type Page } from "@playwright/test"
import { api, newMember, unique } from "./helpers.ts"

interface ProjectDetail {
  readonly slug: string
}

const openFilters = async (page: Page, height: number) => {
  const { slug } = await api<ProjectDetail>(page.request, "POST", "/api/projects", {
    name: unique("Menus project"),
  })
  await page.setViewportSize({ width: 1440, height })
  await page.goto(`/p/${slug}/board`)
  await page.getByRole("button", { name: "Filter", exact: true }).click()
}

test("a submenu stays inside the window and cuts a long name", async ({ page, browser }) => {
  const member = await newMember(page, browser, "Bartholomew Montgomery-Fitzgerald de Albuquerque")
  await member.context.close()
  await openFilters(page, 420)

  await page.getByRole("menuitem", { name: "Assignee" }).hover()
  const person = page.getByRole("menuitemradio", { name: member.name })
  const people = page.getByRole("menu").filter({ has: person })
  await expect(person).toBeAttached()

  const box = await people.boundingBox()
  if (box === null) throw new Error("the submenu is not laid out")
  expect(box.width).toBeLessThanOrEqual(320)
  expect(box.y).toBeGreaterThanOrEqual(0)
  expect(box.y + box.height).toBeLessThanOrEqual(420)
  // Cut with an ellipsis on one line, not wrapped and not widening the menu.
  const cut = await person
    .getByText(member.name)
    .evaluate((label) => label.scrollWidth > label.clientWidth)
  expect(cut).toBe(true)
})

test("moving to another row closes the submenu that was open", async ({ page }) => {
  await openFilters(page, 900)

  const assignee = page.getByRole("menuitem", { name: "Assignee" })
  await assignee.hover()
  await expect(assignee).toHaveAttribute("aria-expanded", "true")
  await expect(page.getByRole("menu")).toHaveCount(2)

  const priority = page.getByRole("menuitem", { name: "Priority" })
  // A pointer that just left a row towards its submenu is let through for a moment; one that
  // keeps moving on the next row opens that row's submenu.
  let step = 0
  await expect(async () => {
    await priority.hover({ position: { x: 20 + (step++ % 20), y: 10 } })
    await expect(priority).toHaveAttribute("aria-expanded", "true", { timeout: 250 })
  }).toPass()
  // Only the row under the pointer has its submenu open: the menu and that one.
  await expect(assignee).toHaveAttribute("aria-expanded", "false")
  await expect(page.getByRole("menu")).toHaveCount(2)
})
