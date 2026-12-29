import AxeBuilder from "@axe-core/playwright"
import { expect, test, type Browser, type Page } from "@playwright/test"
import { readFile } from "node:fs/promises"
import { turnOff, turnOnBundled } from "./components-shared.ts"
import { CALENDAR_API, OWNER_STATE, anotherMember, api, enableCalendar, unique } from "./helpers.ts"

/**
 * Every route of the app (`routeTree.gen.ts`), components' pages included, has no serious or
 * critical axe violation, in the light and the dark theme, at a desktop's and a phone's width. The
 * keys are the routes as the router names them; the first test fails when a route is not here.
 * `{…}` is filled from the fixtures made before the run.
 */
const ROUTES: Readonly<Record<string, ReadonlyArray<string>>> = {
  "/": ["/"],
  "/$": ["/no-such-page"],
  "/admin": ["/admin"],
  "/admin/access": ["/admin/access"],
  "/admin/audit": ["/admin/audit"],
  "/admin/branding": ["/admin/branding"],
  "/admin/channels/$channelId": ["/admin/channels/{privateChannel}"],
  "/admin/components": ["/admin/components"],
  "/admin/docs/$docId": ["/admin/docs/{personalNote}"],
  "/admin/email": ["/admin/email"],
  "/admin/invites": ["/admin/invites"],
  "/admin/maintenance": ["/admin/maintenance"],
  "/admin/members": ["/admin/members"],
  "/admin/projects": ["/admin/projects"],
  "/admin/retention": ["/admin/retention"],
  "/admin/roles": ["/admin/roles"],
  "/admin/security": ["/admin/security"],
  "/admin/storage": ["/admin/storage"],
  "/admin/teams": ["/admin/teams"],
  "/admin/workspace": ["/admin/workspace"],
  "/admin/x/$component": ["/admin/x/probe"],
  "/c/$channelId": ["/c/{channel}"],
  "/c/$channelId/t/$threadId": ["/c/{channel}/t/{message}"],
  "/chat": ["/chat"],
  "/docs": ["/docs"],
  "/docs/$docId": ["/docs/{doc}"],
  "/inbox": ["/inbox"],
  "/my-tasks": ["/my-tasks"],
  "/p/$slug": ["/p/{project}"],
  "/p/$slug/board": ["/p/{project}/board"],
  "/p/$slug/docs": ["/p/{project}/docs"],
  "/p/$slug/docs/$docId": ["/p/{project}/docs/{doc}"],
  "/p/$slug/list": ["/p/{project}/list"],
  "/p/$slug/settings": ["/p/{project}/settings"],
  "/p/$slug/t/$number": ["/p/{project}/t/{task}"],
  "/p/$slug/x/$component/$view": ["/p/{project}/x/calendar/calendar", "/p/{project}/x/probe/notes"],
  "/projects": ["/projects"],
  "/saved": ["/saved"],
  "/search": ["/search?q=a11y"],
  "/settings": ["/settings"],
  "/settings/editor": ["/settings/editor"],
  "/settings/notifications": ["/settings/notifications"],
  "/settings/privacy": ["/settings/privacy"],
  "/settings/profile": ["/settings/profile"],
  "/settings/security": ["/settings/security"],
  "/settings/x/$component": ["/settings/x/calendar"],
  "/t/$taskId": ["/t/{taskId}"],
  "/tags": ["/tags"],
  "/threads": ["/threads"],
  "/x/$component/$": ["/x/calendar/", "/x/calendar/event/{event}", "/x/probe"],
  // Signed out.
  "/forgot-password": ["/forgot-password"],
  "/join/$token": ["/join/no-such-invite"],
  "/login": ["/login"],
  "/reset-password": ["/reset-password?token=no-such-token"],
  "/setup": ["/setup"],
  "/sign-in": ["/sign-in"],
  "/signup": ["/signup"],
}

const SIGNED_OUT: Readonly<Record<string, true>> = {
  "/forgot-password": true,
  "/join/$token": true,
  "/login": true,
  "/reset-password": true,
  "/setup": true,
  "/sign-in": true,
  "/signup": true,
}

const VIEWPORTS = {
  desktop: { width: 1440, height: 900 },
  phone: { width: 375, height: 812 },
} as const

const BLOCKING_IMPACTS: ReadonlyArray<string> = ["serious", "critical"]

const fixtures: Record<string, string> = {}

/** The routes the router knows, as `routeTree.gen.ts` names them, without a trailing `/`. */
const appRoutes = async (): Promise<ReadonlyArray<string>> => {
  const tree = await readFile(new URL("../src/routeTree.gen.ts", import.meta.url), "utf8")
  const paths = [...tree.matchAll(/fullPath: '([^']*)'/g)].map((match) => match[1] ?? "")
  return [...new Set(paths.map((path) => (path === "/" ? path : path.replace(/\/$/, ""))))]
}

test.beforeAll(async ({ browser }) => {
  const context = await browser.newContext({ storageState: OWNER_STATE })
  const page = await context.newPage()
  try {
    await enableCalendar(context.request)
    await turnOnBundled(context.request, "probe")
    const project = await api<{ id: string; slug: string }>(
      context.request,
      "POST",
      "/api/projects",
      {
        name: unique("A11y project"),
      },
    )
    fixtures["project"] = project.slug
    const channel = await api<{ id: string }>(context.request, "POST", "/api/chat/channels", {
      name: unique("a11y room").toLowerCase().replaceAll(" ", "-"),
      kind: "public",
    })
    fixtures["channel"] = channel.id
    const message = await api<{ id: string }>(
      context.request,
      "POST",
      `/api/chat/channels/${channel.id}/messages`,
      {
        body: {
          type: "doc",
          content: [{ type: "paragraph", content: [{ type: "text", text: "Hello" }] }],
        },
      },
    )
    fixtures["message"] = message.id
    const secret = await api<{ id: string }>(context.request, "POST", "/api/chat/channels", {
      name: unique("a11y private").toLowerCase().replaceAll(" ", "-"),
      kind: "private",
    })
    fixtures["privateChannel"] = secret.id
    const doc = await api<{ id: string }>(context.request, "POST", "/api/docs", {
      parentId: project.id,
      title: unique("A11y doc"),
    })
    fixtures["doc"] = doc.id
    const [board] = await api<ReadonlyArray<{ id: string }>>(
      context.request,
      "GET",
      `/api/projects/${project.id}/boards`,
    )
    if (board === undefined) throw new Error("project has no board")
    const task = await api<{ id: string; number: number }>(
      context.request,
      "POST",
      `/api/boards/${board.id}/tasks`,
      { title: unique("A11y task") },
    )
    fixtures["task"] = String(task.number)
    fixtures["taskId"] = task.id
    const calendars = await api<ReadonlyArray<{ id: string; projectId: string }>>(
      context.request,
      "GET",
      `${CALENDAR_API}/calendars`,
    )
    const calendar = calendars.find((entry) => entry.projectId === project.id)
    if (calendar === undefined) throw new Error("project calendar was not created")
    const start = new Date(Math.floor(Date.now() / 3_600_000) * 3_600_000)
    const event = await api<{ id: string }>(
      context.request,
      "POST",
      `${CALENDAR_API}/calendars/${calendar.id}/events`,
      {
        title: unique("A11y event"),
        description: null,
        startsAt: start.toISOString(),
        endsAt: new Date(start.getTime() + 3_600_000).toISOString(),
        allDay: false,
        timezone: "UTC",
        rrule: null,
        location: "",
        attendees: [],
        reminders: [],
      },
    )
    fixtures["event"] = event.id
    const member = await anotherMember(page, browser)
    try {
      const note = await api<{ id: string }>(member.page.request, "POST", "/api/docs/daily", {
        date: "2026-03-04",
      })
      fixtures["personalNote"] = note.id
    } finally {
      await member.context.close()
    }
  } finally {
    await context.close()
  }
})

test.afterAll(async ({ browser }) => {
  const context = await browser.newContext({ storageState: OWNER_STATE })
  try {
    await turnOff(context.request, "probe")
  } finally {
    await context.close()
  }
})

const pathFor = (route: string) =>
  route.replaceAll(/\{(\w+)\}/g, (_, name: string) => fixtures[name] ?? `{${name}}`)

/** The serious and critical axe violations of the page as it is now. */
const blockingViolations = async (page: Page) => {
  const results = await new AxeBuilder({ page }).analyze()
  return results.violations
    .filter((violation) => violation.impact != null && BLOCKING_IMPACTS.includes(violation.impact))
    .map((violation) => ({
      id: violation.id,
      impact: violation.impact,
      targets: violation.nodes.map((node) => node.target),
    }))
}

/**
 * The page has drawn what it loads: nothing busy, no skeleton, and two frames in a row without a
 * change to the DOM. The network is no signal: a page may keep a request open for its own reasons.
 */
const settled = async (page: Page) => {
  await expect(page.locator("main").first()).toBeVisible()
  // A doc's editor comes in its own chunk and starts once the text is synced: it takes a while.
  await expect(page.locator("[aria-busy=true], .skeleton")).toHaveCount(0, { timeout: 30_000 })
  await page.waitForFunction(
    () => {
      const { promise, resolve } = Promise.withResolvers<boolean>()
      let changed = false
      const observer = new MutationObserver(() => (changed = true))
      observer.observe(document.body, {
        subtree: true,
        childList: true,
        attributes: true,
        characterData: true,
      })
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          observer.disconnect()
          resolve(!changed)
        }),
      )
      return promise
    },
    undefined,
    { polling: 100 },
  )
}

/** Loads `path` in the light theme, then in the dark one, and checks each. */
const expectNoBlockingViolations = async (
  browser: Browser,
  path: string,
  signedIn: boolean,
  viewport: { width: number; height: number },
) => {
  const context = await browser.newContext({
    viewport,
    ...(signedIn ? { storageState: OWNER_STATE } : {}),
  })
  try {
    const page = await context.newPage()
    await page.goto(pathFor(path))
    for (const theme of ["light", "dark"] as const) {
      if (theme === "dark") {
        await page.evaluate(() => localStorage.setItem("audit.theme", "dark"))
        await page.reload()
        await expect(page.locator("html")).toHaveClass(/\bdark\b/)
      }
      await settled(page)
      expect(await blockingViolations(page), `${path} in the ${theme} theme`).toEqual([])
    }
  } finally {
    await context.close()
  }
}

test("every route of the app is checked", async () => {
  expect((await appRoutes()).toSorted()).toEqual(Object.keys(ROUTES).toSorted())
})

for (const [name, viewport] of Object.entries(VIEWPORTS)) {
  test.describe(`accessibility on a ${name}`, () => {
    for (const [route, paths] of Object.entries(ROUTES)) {
      for (const path of paths) {
        test(`no serious or critical violations on ${path}`, async ({ browser }) => {
          await expectNoBlockingViolations(browser, path, SIGNED_OUT[route] === undefined, viewport)
        })
      }
    }
  })
}

/** Sets the owner's profile locale; `null` restores the default. */
const setOwnerLocale = async (browser: Browser, locale: string | null) => {
  const context = await browser.newContext({ storageState: OWNER_STATE })
  try {
    await api(context.request, "PATCH", "/api/me/profile", { locale })
  } finally {
    await context.close()
  }
}

test.describe("translations", () => {
  test("the sidebar and the phone tab bar use the pt-BR labels", async ({ browser }) => {
    await setOwnerLocale(browser, "pt-BR")
    try {
      const desktop = await browser.newContext({ storageState: OWNER_STATE })
      try {
        const page = await desktop.newPage()
        await page.goto("/")
        await expect(page.getByRole("link", { name: "Início", exact: true }).first()).toBeVisible()
        await page.goto("/docs")
        await expect(
          page.getByRole("link", { name: "Documentos", exact: true }).first(),
        ).toBeVisible()
      } finally {
        await desktop.close()
      }

      const phone = await browser.newContext({
        storageState: OWNER_STATE,
        viewport: { width: 390, height: 844 },
      })
      try {
        const page = await phone.newPage()
        await page.goto("/")
        const primary = page.getByRole("navigation", { name: "Principal", exact: true })
        await expect(primary).toBeVisible()
        await expect(primary.getByText("Início", { exact: true })).toBeVisible()
      } finally {
        await phone.close()
      }
    } finally {
      await setOwnerLocale(browser, null)
    }
  })
})
