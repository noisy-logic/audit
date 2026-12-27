import { expect, test, type Page } from "@playwright/test"
import { api, enableCalendar, randomProjectKey, unique } from "./helpers.ts"

/** Presses of Tab on each screen: through the skip link, the sidebar and into the page. */
const TAB_STOPS = 45

/**
 * What the focused element looks like now and without focus, itself, its pseudo-elements and the
 * boxes around it (a field draws its focus on the box). Returns a name when nothing changes: axe
 * does not check this.
 */
const focusedWithoutIndicator = (page: Page) =>
  page.evaluate(async () => {
    const element = document.activeElement
    if (!(element instanceof HTMLElement) || element === document.body) return null
    // The note itself: its text cursor shows where the focus is, as in any editor.
    if (element.matches("textarea, [contenteditable=true]")) return null
    const look = () => {
      const parts: string[] = []
      let node: Element | null = element
      for (let depth = 0; node !== null && depth < 4; depth++, node = node.parentElement) {
        for (const pseudo of depth === 0 ? [undefined, "::before", "::after"] : [undefined]) {
          const style = getComputedStyle(node, pseudo)
          const outline =
            style.outlineStyle === "none" ? "" : `${style.outlineWidth} ${style.outlineColor}`
          parts.push(outline, style.boxShadow, style.borderColor, style.backgroundColor)
        }
      }
      return parts.join("|")
    }
    // Read after two frames, so a style that changes with focus has been applied.
    const settled = () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      )
    await settled()
    const focused = look()
    element.blur()
    await settled()
    const blurred = look()
    element.focus({ focusVisible: true } as FocusOptions)
    if (focused !== blurred) return null
    const name = element.getAttribute("aria-label") ?? element.textContent?.trim().slice(0, 40)
    return `${element.tagName.toLowerCase()} "${name}"`
  })

test("every control reached with Tab shows that it has focus", async ({ page }) => {
  await enableCalendar(page.request)
  const key = randomProjectKey()
  const project = await api<{ id: string }>(page.request, "POST", "/api/projects", {
    key,
    name: unique("Focus project"),
  })
  const doc = await api<{ id: string }>(page.request, "POST", "/api/docs", {
    parentId: project.id,
    title: unique("Focus doc"),
  })
  await page.emulateMedia({ reducedMotion: "reduce" })
  const hidden: string[] = []
  for (const path of [
    "/",
    `/p/${key}/board`,
    "/chat",
    "/x/calendar/",
    `/docs/${doc.id}`,
    "/admin/members",
    "/settings/profile",
  ]) {
    await page.goto(path)
    await expect(page.locator("main").first()).toBeVisible()
    await page.waitForLoadState("networkidle")
    for (let press = 0; press < TAB_STOPS; press++) {
      await page.keyboard.press("Tab")
      const name = await focusedWithoutIndicator(page)
      if (name !== null) hidden.push(`${path}: ${name}`)
    }
  }
  expect([...new Set(hidden)]).toEqual([])
})
