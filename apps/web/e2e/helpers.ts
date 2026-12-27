import {
  expect,
  type APIRequestContext,
  type Browser,
  type BrowserContext,
  type Page,
} from "@playwright/test"

/** Base URL of the running server (set by `bun run e2e`). */
export const BASE_URL = process.env.E2E_BASE_URL ?? ""

/** Setup token the runner passes to the server as `SETUP_TOKEN`. */
export const SETUP_TOKEN = process.env.E2E_SETUP_TOKEN ?? ""

/** Saved owner session written by `setup.e2e.ts`; relative to `apps/web`. */
export const OWNER_STATE = "e2e/.auth/owner.json"

export const WORKSPACE_NAME = "E2E Workspace"
export const OWNER = {
  name: "Olivia Owner",
  email: "owner@e2e.test",
  password: "correct horse battery staple",
}

/** Unique suffix so repeated runs against a shared server never collide. */
export const unique = (label: string) => `${label} ${Date.now().toString(36)}`

/** Calls the JSON API as the signed-in user of `request`'s context. Throws on a non-2xx status. */
export const api = async <T>(
  request: APIRequestContext,
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  path: string,
  data?: unknown,
  headers: Readonly<Record<string, string>> = {},
): Promise<T> => {
  const response = await request.fetch(path, {
    method,
    data,
    headers: { origin: BASE_URL, ...headers },
  })
  if (!response.ok()) {
    throw new Error(`${method} ${path} failed: ${response.status()} ${await response.text()}`)
  }
  return (await response.json()) as T
}

/** The bundled calendar's routes. */
export const CALENDAR_API = "/api/components/calendar"

/**
 * Turns the bundled calendar on as the owner: a fresh workspace has it installed but off. Turning
 * it on again when it already is changes nothing.
 */
export const enableCalendar = async (request: APIRequestContext): Promise<void> => {
  const { proof } = await api<{ readonly proof: string }>(
    request,
    "POST",
    "/api/auth/reauthenticate",
    { action: "components.manage", password: OWNER.password },
  )
  await api(request, "POST", "/api/admin/components/calendar/enable", undefined, {
    "reauth-proof": proof,
  })
}

/** The bundled assistant's routes. */
export const ASSISTANT_API = "/api/components/assistant"

/**
 * Turns the bundled assistant on as the owner: a fresh workspace has it installed but off.
 */
/** Turns the bundled graph on as the owner: a workspace set up after the first start has it off. */
export const enableGraph = async (request: APIRequestContext): Promise<void> => {
  await api(request, "POST", "/api/admin/components/graph/enable", { password: OWNER.password })
}

export const enableAssistant = async (request: APIRequestContext): Promise<void> => {
  await api(request, "POST", "/api/admin/components/assistant/enable", { password: OWNER.password })
}

/** Signs the browser in through the sign-in form and waits for the first screen, Projects. */
export const signIn = async (page: Page, email: string, password: string) => {
  await page.goto("/sign-in")
  await page.getByLabel("Email", { exact: true }).fill(email)
  await page.getByLabel("Password", { exact: true }).fill(password)
  await page.getByRole("button", { name: "Sign in", exact: true }).click()
  await expect(page).toHaveURL(/\/projects$/)
}

/**
 * Opens a project's board the way a person does: from the project list, through its link, so the
 * app navigates in place. Loading a page by its address skips what an in-app navigation leaves
 * behind (the claim of the new page on focus), so focus checks start here.
 */
export const openBoard = async (page: Page, slug: string) => {
  await page.goto("/projects")
  await page.getByRole("searchbox", { name: "Search projects", exact: true }).fill(slug)
  await page.locator(`main a[href="/p/${slug}/board"]`).click()
  await expect(page).toHaveURL(new RegExp(`/p/${slug}/board$`))
  await expect(page.getByRole("heading", { level: 1 })).toBeFocused()
}

/** A ProseMirror document with one paragraph, the body shape chat messages and docs use. */
export const paragraph = (text: string) => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
})

/** A ProseMirror document: one paragraph with a text lead-in and a single mention node. */
export const mentionDoc = (mention: { id: string; type: string; label: string }) => ({
  type: "doc",
  content: [
    {
      type: "paragraph",
      content: [
        { type: "text", text: "See " },
        { type: "mention", attrs: { id: mention.id, type: mention.type, label: mention.label } },
      ],
    },
  ],
})

/** Switches the active note to a view (Read, Edit or Source) from the status bar's view menu. */
export const chooseView = async (page: Page, view: "Read" | "Edit" | "Source") => {
  await page
    .getByRole("region", { name: "Status bar" })
    .getByRole("button", { name: /^View: / })
    .click()
  await page.getByRole("menuitemradio", { name: view, exact: true }).click()
}

interface Account {
  readonly email: string
  readonly name: string
}

const MEMBER_PASSWORD = "a member password 123"

const memberContext = (browser: Browser) =>
  browser.newContext({
    baseURL: BASE_URL,
    storageState: { cookies: [], origins: [] },
    permissions: ["clipboard-read", "clipboard-write"],
  })

/** Signs in through the API, not the form, so the form keeps its rate limit for its own tests. */
const signInMember = async (context: BrowserContext, { email, name }: Account) => {
  const signedIn = await context.request.post("/api/auth/sign-in/email", {
    data: { email, password: MEMBER_PASSWORD },
    headers: { origin: BASE_URL },
  })
  if (!signedIn.ok()) throw new Error(`sign-in failed: ${signedIn.status()}`)
  const page = await context.newPage()
  return { context, page, name }
}

const join = async (owner: Page, context: BrowserContext, label: string): Promise<Account> => {
  const email = `${unique(label.toLowerCase()).replaceAll(" ", ".")}@e2e.test`
  const name = unique(label)
  const invite = await api<{ url: string }>(owner.request, "POST", "/api/invites", {
    email,
    role: "member",
  })
  const token = new URL(invite.url).pathname.split("/").at(-1) ?? ""
  const joined = await context.request.post("/api/join", {
    data: { token, name, password: MEMBER_PASSWORD },
    headers: { origin: BASE_URL },
  })
  if (!joined.ok()) throw new Error(`join failed: ${joined.status()}`)
  return { email, name }
}

/** A new workspace member, signed in, in a browser context of their own. */
export const newMember = async (owner: Page, browser: Browser, label = "Member") => {
  const context = await memberContext(browser)
  return signInMember(context, await join(owner, context, label))
}

let someone: Account | undefined

/**
 * A member for tests that need another person and not a new one: the same account every time, as
 * the server allows only 20 joins in ten minutes.
 */
export const anotherMember = async (owner: Page, browser: Browser) => {
  const context = await memberContext(browser)
  someone ??= await join(owner, context, "Someone")
  return signInMember(context, someone)
}
