/**
 * What the component specs share: the probe's sidebar entry, and installing or turning a bundled
 * test component on and off through the API, as the owner, with their password confirmed.
 */
import { expect, type APIRequestContext, type Page } from "@playwright/test"
import { api, BASE_URL, OWNER } from "./helpers.ts"

export const sidebarEntry = (page: Page) =>
  page
    .getByRole("navigation", { name: "Workspace", exact: true })
    .getByRole("link", { name: /^Probe/ })
    // Projects named after the probe are in the sidebar too.
    .and(page.locator('[href="/x/probe"]'))

const proof = async (request: APIRequestContext) =>
  (
    await api<{ proof: string }>(request, "POST", "/api/auth/reauthenticate", {
      action: "components.manage",
      password: OWNER.password,
    })
  ).proof

const send = async (request: APIRequestContext, path: string, data?: unknown) => {
  const response = await request.fetch(path, {
    method: "POST",
    data: data ?? {},
    headers: { origin: BASE_URL, "reauth-proof": await proof(request) },
  })
  expect(response.ok(), `POST ${path}: ${await response.text()}`).toBe(true)
}

/** Installs the bundled `<id>-1.0.0.zip`, or turns it on when it is installed and off. */
export const turnOnBundled = async (request: APIRequestContext, id: string) => {
  const { installed } = await api<{
    installed: ReadonlyArray<{ id: string; status: string }>
  }>(request, "GET", "/api/admin/components")
  const current = installed.find((component) => component.id === id)
  if (current?.status === "enabled") return
  if (current !== undefined && current.status !== "uninstalled")
    return send(request, `/api/admin/components/${id}/enable`)
  const file = `${id}-1.0.0.zip`
  const consent = await api<{ sha256: string; permissions: ReadonlyArray<{ permission: string }> }>(
    request,
    "POST",
    "/api/admin/components/inspect",
    { file },
  )
  await send(request, "/api/admin/components/install", {
    file,
    sha256: consent.sha256,
    permissions: consent.permissions.map((entry) => entry.permission),
  })
}

/** Uninstalls and purges `id` when an earlier spec installed it: the workspace as if it never was. */
export const removeBundled = async (request: APIRequestContext, id: string) => {
  const { installed } = await api<{
    installed: ReadonlyArray<{ id: string; status: string }>
  }>(request, "GET", "/api/admin/components")
  const current = installed.find((component) => component.id === id)
  if (current === undefined) return
  if (current.status !== "uninstalled") await send(request, `/api/admin/components/${id}/uninstall`)
  await send(request, `/api/admin/components/${id}/purge`, { confirm: id })
}

export const turnOff = (request: APIRequestContext, id: string) =>
  send(request, `/api/admin/components/${id}/disable`)
