/**
 * Shared by the Rooms tests: the `rooms` and `rooms-report` fixtures (two components written only
 * against `@audit/component-sdk`), variants of them, a server started with the SDK's test server,
 * and requests as the people of one workspace.
 */
import { startTestServer, type TestServer } from "@audit/component-sdk/testing/server"
import { expect } from "bun:test"
import { randomUUID } from "node:crypto"
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"

export const ROOMS_DIR = join(import.meta.dir, "fixtures/components/rooms")
export const REPORT_DIR = join(import.meta.dir, "fixtures/components/rooms-report")

/**
 * Variants are built inside the repository, so their `@audit/component-sdk` import resolves as
 * the fixtures' own does; the folder is git-ignored and removed by `removeVariants`.
 */
const VARIANTS = join(import.meta.dir, "fixtures/components/.variants")

export interface Variant {
  readonly version?: string
  /** Changes the manifest. */
  readonly manifest?: (manifest: Record<string, unknown>) => Record<string, unknown>
  /** Files to add or replace, by path inside the component folder. */
  readonly files?: Readonly<Record<string, string>>
}

/** A copy of the component in `dir` with `variant` applied; returns its folder. */
export const variant = async (dir: string, change: Variant): Promise<string> => {
  const target = join(VARIANTS, randomUUID())
  await mkdir(VARIANTS, { recursive: true })
  await cp(dir, target, { recursive: true, filter: (path) => !path.includes("node_modules") })
  const file = join(target, "audit-component.json")
  const manifest = JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>
  const changed = change.manifest?.(manifest) ?? manifest
  await writeFile(
    file,
    JSON.stringify(
      change.version === undefined ? changed : { ...changed, version: change.version },
      null,
      2,
    ),
  )
  for (const [path, content] of Object.entries(change.files ?? {})) {
    await Bun.write(join(target, path), content)
  }
  return target
}

export const removeVariants = () => rm(VARIANTS, { recursive: true, force: true })

/**
 * A component of its own, `server` its server module (which may import the SDK), `manifest` its
 * fields beyond the basics Rooms' manifest gives it.
 */
export const custom = (id: string, server: string, manifest: Record<string, unknown> = {}) =>
  variant(ROOMS_DIR, {
    manifest: (base) => ({
      ...base,
      id,
      name: id,
      provides: undefined,
      migrations: undefined,
      contributes: undefined,
      ...manifest,
    }),
    files: { "src/server.ts": server },
  })

export const json = async <A = Record<string, unknown>>(response: Response): Promise<A> => {
  const text = await response.text()
  try {
    return JSON.parse(text) as A
  } catch {
    throw new Error(`Not JSON (${response.status}): ${text}`)
  }
}

/** Polls `check` until it returns a value other than `undefined`, or fails after `ms`. */
export const eventually = async <A>(check: () => Promise<A | undefined>, ms = 20_000) => {
  const until = Date.now() + ms
  for (;;) {
    const value = await check()
    if (value !== undefined) return value
    if (Date.now() > until) throw new Error("timed out waiting")
    await Bun.sleep(100)
  }
}

export interface Installed {
  readonly id: string
  readonly version: string
  readonly status: string
  readonly active: boolean
  readonly lastError: string | null
}

export interface Requests {
  readonly get: (path: string) => Promise<Response>
  readonly post: (path: string, body?: unknown) => Promise<Response>
  readonly patch: (path: string, body?: unknown) => Promise<Response>
  readonly put: (path: string, body?: unknown) => Promise<Response>
  readonly delete: (path: string) => Promise<Response>
}

/** Requests as one person, by their cookie. */
export const as = (server: TestServer, cookie: string | null): Requests => ({
  get: (path: string) => server.fetch("GET", path, cookie),
  post: (path: string, body?: unknown) => server.fetch("POST", path, cookie, body),
  patch: (path: string, body?: unknown) => server.fetch("PATCH", path, cookie, body),
  put: (path: string, body?: unknown) => server.fetch("PUT", path, cookie, body),
  delete: (path: string) => server.fetch("DELETE", path, cookie),
})

export const componentOf = async (server: TestServer, id: string) => {
  const list = await json<{ installed: ReadonlyArray<Installed> }>(
    await server.fetch("GET", "/api/admin/components", server.ownerCookie),
  )
  return list.installed.find((component) => component.id === id)
}

export const installOk = async (server: TestServer, dir: string) => {
  const response = await server.install(dir)
  const body = await response.text()
  expect(`${response.status} ${body}`).toStartWith("200")
  return JSON.parse(body) as Installed
}

/** An owner's lifecycle step, confirmed with a fresh proof. */
export const lifecycle = async (server: TestServer, id: string, step: string, body?: unknown) =>
  server.fetch(
    "POST",
    `/api/admin/components/${id}/${step}`,
    server.ownerCookie,
    body,
    await server.proof(server.ownerCookie, "components.manage"),
  )

/** The owner gives someone a role, confirmed with a fresh proof. */
export const assignRole = async (
  server: TestServer,
  assignment: { readonly roleId: string; readonly userId: string; readonly projectId?: string },
) => {
  const response = await server.fetch(
    "POST",
    "/api/role-assignments",
    server.ownerCookie,
    assignment,
    await server.proof(server.ownerCookie, "roles.manage"),
  )
  expect(response.ok).toBe(true)
  return json<{ id: string }>(response)
}

/** Subscribes `cookie` to its realtime events over `/rpc` and collects them. */
export const subscribe = async (
  server: TestServer,
  cookie: string,
  scopes: ReadonlyArray<string> = ["inbox", "workspace"],
) => {
  const socket = new WebSocket(`${server.origin.replace("http", "ws")}/rpc`, {
    headers: { cookie, origin: server.origin },
  } as Bun.WebSocketOptions)
  const hello = Promise.withResolvers<void>()
  const events: Array<Record<string, unknown>> = []
  socket.addEventListener("open", () =>
    socket.send(
      JSON.stringify({
        _tag: "Request",
        id: "1",
        tag: "realtime.subscribe",
        payload: { scopes },
        headers: [],
      }),
    ),
  )
  socket.addEventListener("message", (message) => {
    const data = JSON.parse(String(message.data)) as {
      _tag: string
      values?: ReadonlyArray<{ _tag: string; event?: Record<string, unknown> }>
    }
    if (data._tag !== "Chunk") return
    for (const value of data.values ?? []) {
      if (value._tag === "Hello") hello.resolve()
      if (value._tag === "Event" && value.event !== undefined) events.push(value.event)
    }
    socket.send(JSON.stringify({ _tag: "Ack", requestId: "1" }))
  })
  await hello.promise
  return { events, close: () => socket.close() }
}

export { startTestServer, type TestServer }
