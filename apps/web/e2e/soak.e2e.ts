import { expect, test, type CDPSession, type Page } from "@playwright/test"
import { OWNER_STATE, api, unique } from "./helpers.ts"

declare global {
  interface Window {
    /** Parts of pages that left, followed without being kept (the doc spec below). */
    followed?: Array<WeakRef<Element>>
  }
}

// Playwright's trace copies the page after every change, and keeps what it copied.
test.use({ storageState: OWNER_STATE, trace: "off", viewport: { width: 1440, height: 900 } })

/**
 * A tab kept open all day: going round the everyday screens with the app's own navigation leaves
 * nothing behind. After each round, back home, the garbage is collected and the page's DOM nodes
 * and event listeners counted (live ones and those still held from screens that left). The first
 * rounds fill caches (code, query data, the editor's parts); from round `SETTLED` on the counts
 * stay put. A page kept by something that outlived it (a module signal, a timer, a query's
 * options) adds its whole tree every round: thousands of nodes, hundreds of listeners.
 */
const ROUNDS = 10
const SETTLED = 3
/**
 * What the counts may move between round `SETTLED` and the last. A query keeps the options of the
 * last page that read it, so a page can stay once until another one reads it (about 600 nodes and
 * 170 listeners were seen); a page kept every round added 1,300 nodes and 60 listeners per round
 * here, 9,000 and 430 over these rounds.
 */
const MARGIN = { nodes: 2000, listeners: 300 }

interface Screen {
  readonly name: string
  readonly path: string
  /** A selector that matches once the screen's content shows. */
  readonly shown: string
}

interface Counts {
  readonly nodes: number
  readonly listeners: number
  readonly heapMb: number
}

/** Goes to `path` the way a link in the app does: the router's own navigation, no reload. */
const go = async (page: Page, screen: Screen) => {
  await page.evaluate((path) => {
    history.pushState(history.state, "", path)
    dispatchEvent(new PopStateEvent("popstate", { state: history.state }))
  }, screen.path)
  await expect(page.locator(screen.shown).first(), screen.name).toBeVisible({ timeout: 15_000 })
}

/** The page's counts once its garbage is collected. */
const count = async (cdp: CDPSession): Promise<Counts> => {
  await cdp.send("HeapProfiler.collectGarbage")
  await cdp.send("HeapProfiler.collectGarbage")
  const { metrics } = await cdp.send("Performance.getMetrics")
  const value = (name: string) => metrics.find((metric) => metric.name === name)?.value ?? 0
  return {
    nodes: value("Nodes"),
    listeners: value("JSEventListeners"),
    heapMb: Math.round(value("JSHeapUsedSize") / 104_857.6) / 10,
  }
}

test("going round the everyday screens leaves nothing behind", async ({ page }) => {
  test.setTimeout(90_000)
  const me = await api<{ userId: string }>(page.request, "GET", "/api/me")
  const project = await api<{ id: string; slug: string }>(page.request, "POST", "/api/projects", {
    name: unique("Soak"),
  })
  const board = await api<{ view: { boardId: string } }>(
    page.request,
    "GET",
    `/api/projects/at/${project.slug}/board`,
  )
  const tomorrow = new Date(Date.now() + 86_400_000).toISOString()
  for (let index = 1; index <= 12; index++) {
    await api(page.request, "POST", `/api/boards/${board.view.boardId}/tasks`, {
      title: `Soak task ${index}`,
      assignees: [me.userId],
      dueAt: tomorrow,
    })
  }
  const doc = await api<{ id: string }>(page.request, "POST", "/api/docs/import", {
    parentId: project.id,
    title: unique("Soak doc"),
    markdown: Array.from(
      { length: 40 },
      (_, index) => `## Part ${index + 1}\n\nSoak text of part ${index + 1}, a few words long.\n`,
    ).join("\n"),
  })
  const channel = await api<{ id: string }>(page.request, "POST", "/api/chat/channels", {
    name: unique("soak").toLowerCase().replaceAll(" ", "-"),
    kind: "public",
  })
  for (let index = 1; index <= 20; index++) {
    const text = `Soak message ${index}, long enough to wrap now and then.`
    await api(page.request, "POST", `/api/chat/channels/${channel.id}/messages`, {
      body: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] },
    })
  }
  const home: Screen = { name: "home", path: "/", shown: 'main a[href^="/p/"][href*="/t/"]' }
  const round: ReadonlyArray<Screen> = [
    { name: "board", path: `/p/${project.slug}/board`, shown: "[data-card-title]" },
    { name: "list", path: `/p/${project.slug}/list`, shown: "main [role=row] >> text=Soak task" },
    { name: "my tasks", path: "/my-tasks", shown: "[data-card-title]" },
    { name: "task", path: `/p/${project.slug}/t/1`, shown: "main >> text=Comments" },
    {
      name: "doc",
      path: `/p/${project.slug}/docs/${doc.id}`,
      shown: '[contenteditable="true"] >> text=Soak text of part 3',
    },
    { name: "chat", path: `/c/${channel.id}`, shown: "[data-message-id]" },
    home,
  ]

  await page.goto("/")
  await expect(page.locator(home.shown).first()).toBeVisible()
  const cdp = await page.context().newCDPSession(page)
  await cdp.send("Performance.enable")
  const counted: Counts[] = []
  for (let index = 1; index <= ROUNDS; index++) {
    for (const screen of round) await go(page, screen)
    // What the screens ask as they leave (a last read, a lingering timer) settles first.
    await page.waitForTimeout(1000)
    counted.push(await count(cdp))
  }
  console.log(
    `[soak] ${counted
      .map(
        (at, index) =>
          `${index + 1}: ${at.nodes} nodes, ${at.listeners} listeners, ${at.heapMb} MB`,
      )
      .join(" | ")}`,
  )
  const settled = counted[SETTLED - 1]!
  const last = counted.at(-1)!
  expect(last.nodes - settled.nodes, "DOM nodes kept").toBeLessThanOrEqual(MARGIN.nodes)
  expect(last.listeners - settled.listeners, "listeners kept").toBeLessThanOrEqual(MARGIN.listeners)
})

/**
 * A doc opened from a page of its project (the board, a task), then left by the app's links. The
 * project's frame stays while the doc replaces the board or the task, so what that page left
 * behind (a query's options, for minutes) reached the frame, and through it the doc: its editor and
 * saved text stayed, a long doc's thousands of nodes per visit. Each editor and saved text is
 * followed by a weak reference: once home and the garbage collected, none may be left.
 */
const DOC_PASSES = 3
/** What home may count above its first count: a few hundred nodes come and go with a late read. */
const DOC_MARGIN = { nodes: 2000, listeners: 200 }

test("a doc opened from its project's board or task, then left, leaves nothing behind", async ({
  page,
}) => {
  test.setTimeout(120_000)
  const project = await api<{ id: string; slug: string }>(page.request, "POST", "/api/projects", {
    name: unique("Doc leak"),
  })
  const board = await api<{ view: { boardId: string } }>(
    page.request,
    "GET",
    `/api/projects/at/${project.slug}/board`,
  )
  for (let index = 1; index <= 4; index++) {
    await api(page.request, "POST", `/api/boards/${board.view.boardId}/tasks`, {
      title: `Doc leak task ${index}`,
    })
  }
  // Long enough that one doc kept is thousands of nodes.
  const doc = await api<{ id: string }>(page.request, "POST", "/api/docs/import", {
    parentId: project.id,
    title: unique("Long doc"),
    markdown: Array.from(
      { length: 120 },
      (_, index) =>
        `## Part ${index + 1}\n\nText of part ${index + 1}, a [link](https://example.com/${index}) and **bold** words.\n\n- one\n- two\n`,
    ).join("\n"),
  })
  const home: Screen = { name: "home", path: "/", shown: 'main a[href^="/p/"]' }
  const docScreen: Screen = {
    name: "doc",
    path: `/p/${project.slug}/docs/${doc.id}`,
    shown: '[contenteditable="true"] >> text=Text of part 3',
  }
  const from: ReadonlyArray<Screen> = [
    { name: "board", path: `/p/${project.slug}/board`, shown: "[data-card-title]" },
    { name: "task", path: `/p/${project.slug}/t/1`, shown: "main >> text=Comments" },
  ]
  /** Out of the project and home by the sidebar's links, as a person goes. */
  const leave = async () => {
    await page
      .getByRole("navigation", { name: "Project views", exact: true })
      .getByRole("link", { name: "Back to Projects", exact: true })
      .click()
    await page
      .getByRole("navigation", { name: "Workspace", exact: true })
      .getByRole("link", { name: "Home", exact: true })
      .click()
    await expect(page.locator(home.shown).first(), "home").toBeVisible({ timeout: 15_000 })
  }
  /** Follows the doc's editor and saved text, without keeping them. */
  const follow = () =>
    page.evaluate(() => {
      const followed = (window.followed ??= [])
      for (const part of document.querySelectorAll('[aria-label="Doc text"], [data-doc-saved]')) {
        followed.push(new WeakRef(part))
      }
      return followed.length
    })
  const left = () =>
    page.evaluate(() => (window.followed ?? []).filter((part) => part.deref() !== undefined).length)
  const pass = async () => {
    for (const screen of from) {
      await go(page, screen)
      await go(page, docScreen)
      await follow()
      await leave()
    }
    await page.waitForTimeout(1000)
  }

  await page.goto("/")
  await expect(page.locator(home.shown).first()).toBeVisible()
  const cdp = await page.context().newCDPSession(page)
  await cdp.send("Performance.enable")
  const counted: Counts[] = []
  for (let index = 1; index <= DOC_PASSES; index++) {
    await pass()
    counted.push(await count(cdp))
  }
  const kept = await left()
  console.log(
    `[doc-leak] ${kept} of ${await follow()} editors and saved texts kept | ${counted
      .map(
        (at, index) =>
          `${index + 1}: ${at.nodes} nodes, ${at.listeners} listeners, ${at.heapMb} MB`,
      )
      .join(" | ")}`,
  )
  expect(kept, "editors and saved texts kept").toBe(0)
  const first = counted[0]!
  const last = counted.at(-1)!
  expect(last.nodes - first.nodes, "DOM nodes kept").toBeLessThanOrEqual(DOC_MARGIN.nodes)
  expect(last.listeners - first.listeners, "listeners kept").toBeLessThanOrEqual(
    DOC_MARGIN.listeners,
  )
})
