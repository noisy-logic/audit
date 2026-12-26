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
  "board",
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

for (const theme of themes) {
  for (const name of pages) {
    test(`every control on ${name} shows focus in ${theme}`, async ({ page }) => {
      await checkFocus(page, name, theme)
    })
  }
}

/** Tabs through the page, then compares the pixels around each stop's visible control with and without focus. */
const checkFocus = async (page: Page, name: string, theme: (typeof themes)[number]) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await open(page, name, theme)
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
    // The area the indicator may cover: the control's field or row, with room for an outer ring.
    const box = await element.evaluate((node) => {
      // The visible control: a field's shell, or what is drawn after a visually hidden input.
      const hidden = node.getBoundingClientRect().width <= 2
      // A stretched link draws its ring on `::after`, over its positioned ancestor (a card).
      const stretched = getComputedStyle(node, "::after").position === "absolute"
      const area =
        node.closest("[data-slot=field]") ??
        (stretched ? ((node as HTMLElement).offsetParent ?? node) : undefined) ??
        (hidden ? (node.nextElementSibling ?? node.parentElement ?? node) : node)
      area.scrollIntoView({ block: "center", inline: "nearest" })
      const rect = area.getBoundingClientRect()
      return {
        x: Math.max(0, rect.x + scrollX - 5),
        y: Math.max(0, rect.y + scrollY - 5),
        width: rect.width + 10,
        height: rect.height + 10,
      }
    })
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
    const before = await page.screenshot({ clip: box, animations: "disabled" })
    // A key press first, so the browser treats the focus as keyboard focus (`:focus-visible`).
    await page.keyboard.press("Shift")
    await element.evaluate((node) => (node as HTMLElement).focus({ preventScroll: true }))
    const after = await page.screenshot({ clip: box, animations: "disabled" })
    if (before.equals(after))
      invisible.push(await element.evaluate((node) => node.outerHTML.slice(0, 160)))
  }
  expect(invisible).toEqual([])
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
          // Visually hidden text (1 px boxes) is read, not shown.
          if (rect.width <= 1 || style.visibility === "hidden" || element.closest(".sr-only"))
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
          // A stretched link (a card's title) is operated through the whole card.
          if (getComputedStyle(element, "::after").position === "absolute")
            target = (element as HTMLElement).offsetParent ?? element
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

/** Overlays in their open state: each step opens one from a fresh page and names its screenshot. */
const openStates: ReadonlyArray<{
  name: string
  page: string
  phoneOnly?: boolean
  desktopOnly?: boolean
  run: (page: Page) => Promise<void>
}> = [
  {
    name: "menu-submenu",
    page: "overlays",
    run: async (page) => {
      await page.getByRole("button", { name: "Actions", exact: true }).focus()
      await page.keyboard.press("Enter")
      await page.waitForTimeout(150)
      await page.keyboard.press("ArrowDown")
      await page.keyboard.press("ArrowDown")
      await page.keyboard.press("ArrowDown")
      await page.keyboard.press("ArrowRight")
    },
  },
  {
    name: "context-menu",
    page: "overlays",
    run: async (page) => {
      await page.getByText("Right-click this task card").click({ button: "right" })
    },
  },
  {
    name: "select",
    page: "selection",
    run: async (page) => {
      await page.getByRole("button", { name: /^Role/ }).click()
    },
  },
  {
    name: "combobox",
    page: "selection",
    run: async (page) => {
      await page.getByRole("combobox", { name: "Assignee" }).click()
      await page.keyboard.press("ArrowDown")
    },
  },
  {
    name: "multi-select",
    page: "selection",
    run: async (page) => {
      await page.getByRole("combobox", { name: "Reviewers" }).click()
    },
  },
  {
    name: "date-picker",
    page: "fields",
    run: async (page) => {
      await page.getByRole("button", { name: "Choose date" }).first().click()
    },
  },
  {
    name: "time-field",
    page: "fields",
    run: async (page) => {
      await page.getByRole("textbox", { name: "Starts at" }).click()
      await page.keyboard.press("ArrowUp")
    },
  },
  {
    name: "tooltip",
    page: "overlays",
    desktopOnly: true,
    run: async (page) => {
      await page.getByRole("button", { name: "Invite people" }).hover()
      await page.waitForTimeout(700)
    },
  },
  {
    name: "popover",
    page: "overlays",
    run: async (page) => {
      await page.getByRole("button", { name: "Share", exact: true }).click()
    },
  },
  {
    name: "dialog",
    page: "overlays",
    run: async (page) => {
      await page.getByRole("button", { name: "Rename project" }).click()
    },
  },
  {
    name: "typed-confirm",
    page: "overlays",
    run: async (page) => {
      await page.getByRole("button", { name: "Delete project" }).click()
      await page.waitForTimeout(250)
      await page.keyboard.type("website")
    },
  },
  {
    name: "side-panel",
    page: "overlays",
    run: async (page) => {
      await page.getByRole("button", { name: "Open WEB-128" }).click()
    },
  },
  {
    name: "bottom-sheet",
    page: "overlays",
    run: async (page) => {
      await page.getByRole("button", { name: "Task actions" }).click()
    },
  },
  {
    name: "toasts",
    page: "overlays",
    run: async (page) => {
      // From the keyboard: the toasts cover the buttons that make them.
      for (const name of ["Success", "With undo", "Error"]) {
        await page.getByRole("button", { name }).focus()
        await page.keyboard.press("Enter")
      }
    },
  },
  {
    name: "palette",
    page: "table",
    run: async (page) => {
      await page.keyboard.press("Control+k")
      await page.waitForTimeout(150)
      await page.keyboard.type("se")
    },
  },
  {
    name: "palette-empty",
    page: "table",
    run: async (page) => {
      await page.keyboard.press("Control+k")
      await page.waitForTimeout(150)
      await page.keyboard.type("zzz")
    },
  },
  {
    name: "sidebar-drawer",
    page: "board",
    phoneOnly: true,
    run: async (page) => {
      await page.getByRole("button", { name: "Open navigation" }).click()
    },
  },
  {
    name: "rail-peek",
    page: "board",
    desktopOnly: true,
    run: async (page) => {
      await page.getByRole("button", { name: "Collapse sidebar" }).click()
      await page.mouse.move(400, 500)
      await page.waitForTimeout(300)
      await page.mouse.move(20, 300)
    },
  },
]

test.describe("open-state screenshots", () => {
  test.skip(shots === undefined || shots === "", "set KIT_SHOTS to save them")
  for (const width of [1440, 375]) {
    for (const theme of themes) {
      test(`overlays open at ${width} px in ${theme}`, async ({ browser }) => {
        test.setTimeout(400_000)
        await mkdir(`${shots}/open`, { recursive: true })
        const context = await browser.newContext({
          viewport: { width, height: 900 },
          ...(width < 768 ? { isMobile: true, hasTouch: true } : {}),
        })
        const page = await context.newPage()
        for (const state of openStates) {
          if ((state.phoneOnly && width >= 768) || (state.desktopOnly && width < 768)) continue
          // A fresh document each time, so nothing stays open from the step before.
          await page.goto("about:blank")
          await open(page, state.page, theme)
          await state.run(page)
          await page.waitForTimeout(500)
          await page.screenshot({ path: `${shots}/open/${state.name}-${width}-${theme}.png` })
        }
        await context.close()
      })
    }
  }
})
