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
 * Turns the official component `id` on as the owner: installed from the store (the setup chose
 * none), or enabled when it is off. When it already is on, nothing changes.
 */
const turnOn = async (request: APIRequestContext, id: string): Promise<void> => {
  const { components } = await api<{
    components: ReadonlyArray<{ id: string; file: string; status: string | null }>
  }>(request, "GET", "/api/admin/components/official")
  const entry = components.find((component) => component.id === id)
  if (entry === undefined) throw new Error(`${id} is not an official component`)
  if (entry.status === "enabled") return
  const { proof } = await api<{ proof: string }>(request, "POST", "/api/auth/reauthenticate", {
    action: "components.manage",
    password: OWNER.password,
  })
  const send = async (path: string, data?: unknown) => {
    const response = await request.fetch(path, {
      method: "POST",
      data,
      headers: { origin: BASE_URL, "reauth-proof": proof },
    })
    if (!response.ok()) {
      throw new Error(`POST ${path} failed: ${response.status()} ${await response.text()}`)
    }
  }
  if (entry.status !== null) return send(`/api/admin/components/${id}/enable`)
  const consent = await api<{ sha256: string; permissions: ReadonlyArray<{ permission: string }> }>(
    request,
    "POST",
    "/api/admin/components/inspect",
    { file: entry.file },
  )
  return send("/api/admin/components/install", {
    file: entry.file,
    sha256: consent.sha256,
    permissions: consent.permissions.map((item) => item.permission),
  })
}

/** Turns the bundled calendar on as the owner (`turnOn`). */
export const enableCalendar = (request: APIRequestContext) => turnOn(request, "calendar")

/** The bundled assistant's routes. */
export const ASSISTANT_API = "/api/components/assistant"

/** Turns the bundled graph on as the owner (`turnOn`). */
export const enableGraph = (request: APIRequestContext) => turnOn(request, "graph")

/** Turns the bundled assistant on as the owner (`turnOn`). */
export const enableAssistant = (request: APIRequestContext) => turnOn(request, "assistant")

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

/**
 * Installs the bundled package named `name` (the probe test component, say) as the owner when it
 * is not installed yet; the store's own spec installs through the page.
 */
export const installBundled = async (request: APIRequestContext, name: string): Promise<void> => {
  const list = await api<{
    installed: ReadonlyArray<{ name: string; status: string }>
    available: ReadonlyArray<{ file: string; name: string | null }>
  }>(request, "GET", "/api/admin/components")
  if (list.installed.some((entry) => entry.name === name && entry.status !== "uninstalled")) return
  const bundle = list.available.find((entry) => entry.name === name)
  if (bundle === undefined) throw new Error(`${name} is not bundled with this server`)
  const { proof } = await api<{ proof: string }>(request, "POST", "/api/auth/reauthenticate", {
    action: "components.manage",
    password: OWNER.password,
  })
  const consent = await api<{ sha256: string; permissions: ReadonlyArray<{ permission: string }> }>(
    request,
    "POST",
    "/api/admin/components/inspect",
    { file: bundle.file },
  )
  await api(
    request,
    "POST",
    "/api/admin/components/install",
    {
      file: bundle.file,
      sha256: consent.sha256,
      permissions: consent.permissions.map((item) => item.permission),
    },
    { "reauth-proof": proof },
  )
}
