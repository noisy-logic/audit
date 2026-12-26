import { AxeBuilder } from "@axe-core/playwright"
import { expect, test, type Page } from "@playwright/test"
import { mkdir } from "node:fs/promises"

const pages = [
  "foundations",
  "actions",
  "fields",
  "selection",
  "navigation",
  "overlays",
  "feedback",
  "data",
  "settings",
  "table",
  "object",
]
const themes = ["light", "dark"] as const

const open = async (page: Page, name: string, theme: (typeof themes)[number] = "light") => {
  await page.goto(`/?theme=${theme}#/${name}`)
  await page.locator("main h1").first().waitFor({ state: "attached" })
  // Let entrance animations finish so axe and screenshots see the resting colours.
  await page.waitForTimeout(400)
}

for (const theme of themes) {
  for (const name of pages) {
    test(`axe finds nothing on ${name} in ${theme}`, async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 900 })
      await open(page, name, theme)
      const { violations } = await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"])
        .analyze()
      expect(
        violations.map(
          (violation) =>
            `${violation.id}: ${violation.nodes.map((node) => node.target.join(" ")).join(", ")}`,
        ),
      ).toEqual([])
    })
  }
}

for (const name of pages) {
  test(`every control on ${name} shows focus`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await open(page, name)
    // Walk the tab order once, numbering every stop.
    const stops: Array<string> = []
    for (let step = 0; step < 200; step++) {
      await page.keyboard.press("Tab")
      const id = await page.evaluate((index) => {
        const element = document.activeElement
        if (element === null || element === document.body) return null
        if (element.hasAttribute("data-stop")) return "seen"
        element.setAttribute("data-stop", String(index))
        return String(index)
      }, step)
      if (id === null || id === "seen") break
      stops.push(id)
    }
    expect(stops.length).toBeGreaterThan(0)
    const invisible: Array<string> = []
    for (const stop of stops) {
      const element = page.locator(`[data-stop="${stop}"]`)
      await element.scrollIntoViewIfNeeded()
      // The area the indicator may cover: the control's field or row, with room for an outer ring.
      const box = await element.evaluate((node) => {
        const area = node.closest("[data-slot=field], .group") ?? node
        const rect = (
          area.getBoundingClientRect().width > 2 ? area : (node.parentElement ?? node)
        ).getBoundingClientRect()
        return {
          x: Math.max(0, rect.x - 5),
          y: Math.max(0, rect.y - 5),
          width: rect.width + 10,
          height: rect.height + 10,
        }
      })
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
      const before = await page.screenshot({ clip: box, animations: "disabled" })
      // A key press first, so the browser treats the focus as keyboard focus (`:focus-visible`).
      await page.keyboard.press("Shift")
      await element.focus()
      const after = await page.screenshot({ clip: box, animations: "disabled" })
      if (before.equals(after))
        invisible.push(await element.evaluate((node) => node.outerHTML.slice(0, 160)))
    }
    expect(invisible).toEqual([])
  })
}

test.describe("phones", () => {
  test.use({ isMobile: true, hasTouch: true })

  for (const name of pages) {
    test(`nothing on ${name} is clipped at 320 px`, async ({ page }) => {
      await page.setViewportSize({ width: 320, height: 800 })
      await open(page, name)
      const problems = await page.evaluate(() => {
        const out: Array<string> = []
        const main = document.getElementById("main") as HTMLElement
        if (main.scrollWidth > main.clientWidth + 1)
          out.push(`page scrolls sideways: ${main.scrollWidth}px`)
        const scrollsSideways = (element: Element) => {
          for (
            let node = element.parentElement;
            node !== null && node !== main;
            node = node.parentElement
          ) {
            const style = getComputedStyle(node)
            if (
              (style.overflowX === "auto" || style.overflowX === "scroll") &&
              node.scrollWidth > node.clientWidth
            )
              return true
          }
          return false
        }
        for (const element of main.querySelectorAll("*")) {
          const own = [...element.childNodes].some(
            (child) => child.nodeType === Node.TEXT_NODE && child.textContent?.trim(),
          )
          if (!own) continue
          const style = getComputedStyle(element)
          const rect = element.getBoundingClientRect()
          if (rect.width === 0 || style.visibility === "hidden" || element.closest(".sr-only"))
            continue
          const cut =
            (style.overflowX === "hidden" || style.overflowX === "clip") &&
            element.scrollWidth > element.clientWidth + 1
          if (cut && style.textOverflow !== "ellipsis")
            out.push(`clipped: ${element.textContent?.trim().slice(0, 40)}`)
          if ((rect.right > 321 || rect.left < -1) && !scrollsSideways(element))
            out.push(`outside the screen: ${element.textContent?.trim().slice(0, 40)}`)
        }
        return out
      })
      expect(problems).toEqual([])
    })

    test(`touch targets on ${name} are 44 px`, async ({ page }) => {
      await page.setViewportSize({ width: 375, height: 800 })
      await open(page, name)
      const small = await page.evaluate(() => {
        const main = document.getElementById("main") as HTMLElement
        const selector =
          "button, a[href], input:not([type=hidden]), select, textarea, [role=button], [role=tab], [role=radio], [role=checkbox], [role=switch], [role=treeitem], [role=separator][tabindex]"
        const out: Array<string> = []
        for (const element of [document.querySelector("header"), main].flatMap((root) => [
          ...(root?.querySelectorAll(selector) ?? []),
        ])) {
          // Inline links in running text are exempt (WCAG 2.5.8).
          if (element.tagName === "A" && element.closest("p")) continue
          // A field is operated through its whole shell; a visually hidden input through its item.
          let target: Element = element.closest("[data-slot=field]") ?? element
          if (target.getBoundingClientRect().width <= 1) target = element.parentElement ?? element
          const rect = target.getBoundingClientRect()
          const style = getComputedStyle(target)
          if (
            rect.width === 0 ||
            style.visibility === "hidden" ||
            target.closest("[aria-hidden=true]")
          )
            continue
          if (Math.round(rect.height) < 44 || Math.round(rect.width) < 44) {
            out.push(
              `${Math.round(rect.width)}×${Math.round(rect.height)} ${element.tagName.toLowerCase()} "${(element.getAttribute("aria-label") ?? element.textContent ?? "").trim().slice(0, 30)}"`,
            )
          }
        }
        return out
      })
      expect(small).toEqual([])
    })
  }
})

const shots = process.env.KIT_SHOTS
test.describe("screenshots", () => {
  test.skip(shots === undefined || shots === "", "set KIT_SHOTS to save them")
  for (const width of [1440, 375]) {
    for (const theme of themes) {
      test(`${width} px in ${theme}`, async ({ browser }) => {
        await mkdir(shots as string, { recursive: true })
        const context = await browser.newContext({
          viewport: { width, height: 900 },
          ...(width < 768 ? { isMobile: true, hasTouch: true } : {}),
        })
        const page = await context.newPage()
        for (const name of pages) {
          await page.setViewportSize({ width, height: 900 })
          await open(page, name, theme)
          // The gallery scrolls inside <main>: grow the viewport to the whole page.
          const height = await page.evaluate(
            () =>
              (document.querySelector("header")?.getBoundingClientRect().height ?? 0) +
              (document.getElementById("main")?.scrollHeight ?? 0),
          )
          await page.setViewportSize({ width, height: Math.ceil(height) })
          await page.waitForTimeout(200)
          await page.screenshot({
            path: `${shots}/${name}-${width}-${theme}.png`,
            animations: "disabled",
          })
        }
        await context.close()
      })
    }
  }
})
