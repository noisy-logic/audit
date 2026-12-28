/** What the home, inbox and search specs set up through the API. */
import AxeBuilder from "@axe-core/playwright"
import { expect, type APIRequestContext, type Page } from "@playwright/test"
import { api, BASE_URL, unique } from "./helpers.ts"

export interface Project {
  readonly id: string
  readonly slug: string
  readonly name: string
  readonly boardId: string
}

export interface Task {
  readonly id: string
  readonly number: number
}

export const createProject = async (
  request: APIRequestContext,
  label: string,
  fields: Record<string, unknown> = {},
): Promise<Project> => {
  const name = unique(label)
  const created = await api<{ id: string; slug: string }>(request, "POST", "/api/projects", {
    name,
    ...fields,
  })
  const [board] = await api<ReadonlyArray<{ id: string }>>(
    request,
    "GET",
    `/api/projects/${created.id}/boards`,
  )
  return { ...created, name, boardId: board!.id }
}

export const createTask = (
  request: APIRequestContext,
  project: Project,
  title: string,
  fields: { assignees?: ReadonlyArray<string>; dueAt?: string; description?: unknown } = {},
) => api<Task>(request, "POST", `/api/boards/${project.boardId}/tasks`, { title, ...fields })

export const send = async (request: APIRequestContext, path: string, data: unknown = {}) => {
  const response = await request.post(path, { data, headers: { origin: BASE_URL } })
  if (!response.ok()) throw new Error(`POST ${path} failed: ${response.status()}`)
}

export const userIdOf = async (request: APIRequestContext) =>
  (await api<{ userId: string }>(request, "GET", "/api/me")).userId

/** An ISO day `days` from today (UTC, as due dates are kept). */
export const dayFromToday = (days: number) =>
  new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10)

/** Waits until search knows `title`: the index catches up on its own. */
export const searchable = (request: APIRequestContext, title: string) =>
  expect
    .poll(
      async () =>
        (
          await api<{ hits: ReadonlyArray<{ title: string }> }>(
            request,
            "GET",
            `/api/search?q=${encodeURIComponent(title)}`,
          )
        ).hits.some((hit) => hit.title === title),
      { timeout: 20_000 },
    )
    .toBe(true)

/** Loads `path` and fails on any serious or critical axe violation. */
export const expectAccessible = async (page: Page, path: string) => {
  await page.goto(path)
  await expect(page.locator("main").first()).toBeVisible()
  // Present, not necessarily shown: on a phone the top bar names the page and its heading is read.
  await expect(page.getByRole("heading", { level: 1 })).toBeAttached()
  await page.waitForLoadState("networkidle")
  const results = await new AxeBuilder({ page }).analyze()
  expect(
    results.violations
      .filter((violation) => violation.impact === "serious" || violation.impact === "critical")
      .map((violation) => ({
        id: violation.id,
        targets: violation.nodes.map((node) => node.target),
      })),
  ).toEqual([])
}
