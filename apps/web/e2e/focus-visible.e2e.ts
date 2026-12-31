import { expect, test, type Locator, type Page } from "@playwright/test"
import { api, paragraph, unique } from "./helpers.ts"
import { createProject, createTask } from "./home-shared.ts"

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
  const project = await api<{ id: string; slug: string }>(page.request, "POST", "/api/projects", {
    name: unique("Focus project"),
  })
  const boards = await api<ReadonlyArray<{ id: string }>>(
    page.request,
    "GET",
    `/api/projects/${project.id}/boards`,
  )
  // A card on the board and a task for the side panel.
  await api(page.request, "POST", `/api/boards/${boards[0]!.id}/tasks`, {
    title: unique("Focus task"),
  })
  await page.emulateMedia({ reducedMotion: "reduce" })
  const hidden: string[] = []
  // The screens the interface has; the rest join this list as they are rebuilt.
  for (const path of ["/projects", `/p/${project.slug}/board`, `/p/${project.slug}/board?task=1`]) {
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

/** A control that opens something, and where to find it. */
interface Opener {
  readonly kind: string
  /** Goes to the page and returns the control. */
  readonly show: (page: Page) => Promise<Locator>
  /** What it opens: a menu, a list, a popover. */
  readonly opens: (page: Page) => Locator
  /** The key that opens it from the keyboard. */
  readonly key: string
}

/**
 * How a control and the three boxes around it look, and the tooltips on the page: what a pointer,
 * the focus or an open menu changes, and what must be gone once it is closed and the pointer left.
 */
const lookOf = (control: Locator) =>
  control.evaluate((element) => {
    const parts: string[] = []
    let node: Element | null = element
    for (let depth = 0; node !== null && depth < 4; depth++, node = node.parentElement) {
      const style = getComputedStyle(node)
      const outline =
        style.outlineStyle === "none" ? "" : `${style.outlineWidth} ${style.outlineColor}`
      parts.push(
        [style.backgroundColor, style.borderColor, outline, style.boxShadow, style.opacity].join(
          " ",
        ),
      )
    }
    const tooltips = [...document.querySelectorAll("[role=tooltip]")].filter((tooltip) =>
      tooltip.checkVisibility(),
    )
    return { parts, tooltips: tooltips.length }
  })

test("after the mouse closes a menu, a list or a popover and leaves, nothing looks open or focused", async ({
  page,
}) => {
  test.setTimeout(240_000)
  await page.setViewportSize({ width: 1440, height: 900 })
  // No transitions: each look is read where it ends.
  await page.emulateMedia({ reducedMotion: "reduce" })
  const project = await createProject(page.request, "Mouse looks")
  const card = await createTask(page.request, project, unique("Mouse card"))
  const channel = await api<{ id: string }>(page.request, "POST", "/api/chat/channels", {
    name: unique("mouse looks").toLowerCase().replaceAll(" ", "-"),
    kind: "public",
  })
  const said = unique("Mouse message")
  await api(page.request, "POST", `/api/chat/channels/${channel.id}/messages`, {
    body: paragraph(said),
  })
  const board = async (page: Page) => {
    await page.goto(`/p/${project.slug}/board`)
    await expect(page.locator(`[data-task-id="${card.id}"]`)).toBeVisible()
  }
  const message = (page: Page) =>
    page.getByRole("article", { name: /^Olivia Owner, / }).filter({ hasText: said })
  const openers: ReadonlyArray<Opener> = [
    {
      kind: "a dropdown menu (a column's options)",
      show: async (page) => {
        await board(page)
        return page.getByRole("button", { name: "Backlog options", exact: true })
      },
      opens: (page) => page.getByRole("menu"),
      key: "Enter",
    },
    {
      kind: 'a card\'s "…" menu',
      show: async (page) => {
        await board(page)
        return page.locator(`[data-task-id="${card.id}"]`).getByRole("button", {
          name: /^Actions for /,
        })
      },
      opens: (page) => page.getByRole("menu"),
      key: "Enter",
    },
    {
      kind: 'a list row\'s "…" menu',
      show: async (page) => {
        await page.goto(`/p/${project.slug}/list`)
        return page.locator(`[data-task-id="${card.id}"]`).getByRole("button", {
          name: /^Actions for /,
        })
      },
      opens: (page) => page.getByRole("menu"),
      key: "Enter",
    },
    {
      kind: "a popover with a search field (Switch project)",
      show: async (page) => {
        await board(page)
        return page.getByRole("button", { name: "Switch project", exact: true })
      },
      opens: (page) => page.getByRole("dialog", { name: "Switch project" }),
      key: "Enter",
    },
    {
      kind: "a select (Language)",
      show: async (page) => {
        await page.goto("/settings/profile")
        return page.getByRole("button", { name: /^Language/ })
      },
      opens: (page) => page.getByRole("listbox"),
      key: "ArrowDown",
    },
    {
      kind: "a message's reaction menu, in a row that shows its actions on hover",
      show: async (page) => {
        await page.goto(`/c/${channel.id}`)
        await message(page).hover()
        return message(page).getByRole("button", { name: "Add reaction", exact: true })
      },
      opens: (page) => page.getByRole("menu"),
      key: "Enter",
    },
    {
      kind: 'a message\'s "More actions" menu',
      show: async (page) => {
        await page.goto(`/c/${channel.id}`)
        await message(page).hover()
        return message(page).getByRole("button", { name: "More actions", exact: true })
      },
      opens: (page) => page.getByRole("menu"),
      key: "Enter",
    },
  ]
  /** A point of the page with nothing to press under it. */
  const blank = () =>
    page.evaluate(() => {
      const pressable =
        "a, button, input, textarea, select, label, [contenteditable], [role=button], [role=row], [role=option], [role=menuitem], [role=tab], [role=dialog], [data-task-id], article, [data-popper-positioner]"
      const area = { top: 0, left: 0, bottom: innerHeight, right: innerWidth }
      for (let y = area.bottom - 8; y > area.top + 8; y -= 23)
        for (let x = area.right - 12; x > area.left + 8; x -= 37) {
          const under = document.elementFromPoint(x, y)
          if (under !== null && under.closest(pressable) === null) return { x, y }
        }
      throw new Error(
        `no blank point: ${document.elementFromPoint(innerWidth / 2, innerHeight / 2)?.outerHTML.slice(0, 200)}`,
      )
    })
  /** Off every control: the pointer leaves, and nothing keeps the focus. */
  const away = async () => {
    const point = await blank()
    await page.mouse.move(point.x, point.y)
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  }
  for (const opener of openers) {
    const control = await opener.show(page)
    await expect(control).toBeAttached()
    await away()
    const rest = await lookOf(control)
    for (const close of ["outside", "again"] as const) {
      const how = `${opener.kind}, closed by a click ${close === "outside" ? "outside" : "on it again"}`
      await control.hover()
      await control.click()
      await expect(opener.opens(page), how).toBeVisible()
      const point = await blank()
      if (close === "outside") await page.mouse.click(point.x, point.y)
      else await control.click()
      await expect(opener.opens(page), how).toBeHidden()
      await page.mouse.move(point.x, point.y)
      await expect.poll(() => lookOf(control), how).toEqual(rest)
      // The focus may stay on it, for the keyboard, but it shows no ring.
      expect(await control.evaluate((element) => element.matches(":focus-visible")), how).toBe(
        false,
      )
      await away()
    }
    // From the keyboard the focus comes back with its ring.
    await control.focus()
    await page.keyboard.press(opener.key)
    await expect(opener.opens(page), opener.kind).toBeVisible()
    await page.keyboard.press("Escape")
    await expect(opener.opens(page), opener.kind).toBeHidden()
    await expect(control, opener.kind).toBeFocused()
    expect(
      await control.evaluate((element) => element.matches(":focus-visible")),
      `${opener.kind}, closed by Escape`,
    ).toBe(true)
  }

  // Clicked, a message takes the focus for the arrows: its row is not left tinted once the pointer
  // goes; a hover alone leaves no tooltip behind.
  await page.goto(`/c/${channel.id}`)
  await away()
  const rest = await lookOf(message(page))
  await message(page).getByText(said).click()
  const off = await blank()
  await page.mouse.move(off.x, off.y)
  await expect.poll(() => lookOf(message(page))).toEqual(rest)
  await message(page).hover()
  const tooltipped = message(page).getByRole("button", { name: "Reply", exact: true })
  await tooltipped.hover()
  await expect(page.getByRole("tooltip")).toBeVisible()
  await away()
  await expect(page.getByRole("tooltip")).toBeHidden()
})
