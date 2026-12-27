/**
 * Accessibility of the settings pages, the admin console, the component store and a project's
 * settings: no serious or critical axe violation, light and dark, and on a phone. The other
 * screens' routes are in `a11y.e2e.ts`.
 */
import AxeBuilder from "@axe-core/playwright"
import { expect, test, type BrowserContext, type Page } from "@playwright/test"
import { OWNER_STATE, api, unique } from "./helpers.ts"

const ROUTES: ReadonlyArray<string> = [
  "/settings/profile",
  "/settings/notifications",
  "/settings/editor",
  "/settings/security",
  "/settings/privacy",
  "/p/{project}/settings",
  "/admin",
  "/admin/workspace",
  "/admin/branding",
  "/admin/members",
  "/admin/invites",
  "/admin/teams",
  "/admin/roles",
  "/admin/access",
  "/admin/projects",
  "/admin/security",
  "/admin/audit",
  "/admin/retention",
  "/admin/email",
  "/admin/storage",
  "/admin/maintenance",
  "/admin/components",
]

const PHONE_ROUTES: ReadonlyArray<string> = [
  "/settings/profile",
  "/settings/security",
  "/p/{project}/settings",
  "/admin/members",
  "/admin/components",
]

const BLOCKING_IMPACTS: ReadonlyArray<string> = ["serious", "critical"]

let projectSlug = ""

test.beforeAll(async ({ browser }) => {
  const context = await browser.newContext({ storageState: OWNER_STATE })
  try {
    const project = await api<{ slug: string }>(context.request, "POST", "/api/projects", {
      name: unique("A11y settings project"),
    })
    projectSlug = project.slug
  } finally {
    await context.close()
  }
})

const expectNoBlockingViolations = async (page: Page, route: string) => {
  await page.goto(route.replace("{project}", projectSlug))
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible()
  await page.waitForLoadState("networkidle")
  const results = await new AxeBuilder({ page }).analyze()
  const blocking = results.violations.filter(
    (violation) => violation.impact != null && BLOCKING_IMPACTS.includes(violation.impact),
  )
  expect(
    blocking.map((violation) => ({
      id: violation.id,
      impact: violation.impact,
      targets: violation.nodes.map((node) => node.target),
    })),
  ).toEqual([])
}

for (const [label, options] of [
  ["light", {}],
  ["dark", { dark: true }],
  ["a phone", { phone: true }],
] as const) {
  test.describe(`settings and admin accessibility in ${label}`, () => {
    let context: BrowserContext

    test.beforeEach(async ({ browser }) => {
      context = await browser.newContext({
        storageState: OWNER_STATE,
        ...("phone" in options ? { viewport: { width: 390, height: 844 } } : {}),
      })
      if ("dark" in options)
        await context.addInitScript(() => localStorage.setItem("audit.theme", "dark"))
    })

    test.afterEach(async () => {
      await context.close()
    })

    for (const route of "phone" in options ? PHONE_ROUTES : ROUTES) {
      test(`no serious or critical violations on ${route}`, async () => {
        await expectNoBlockingViolations(await context.newPage(), route)
      })
    }
  })
}
