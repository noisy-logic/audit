/**
 * `@audit/component-sdk/testing/server`: the real server for a component's tests, on a fresh
 * migrated Postgres database (`TEST_DATABASE_URL`) with a workspace and its owner. Components are
 * built from their folders into the server's bundled folder and installed through the API as the
 * owner, so their migrations, the manifest checks, activation, the app's authorization, audit
 * entries and events all run as in production. Slower than `createTestHost`; use it for what
 * crosses into core.
 */
import { mkdir } from "node:fs/promises"
import { buildComponent } from "./build.ts"
import { type RunningServer, startServer } from "@audit/server/src/main.ts"
import type { ComponentLimits } from "@audit/infrastructure/components/runtime"
import { parseComponentPrivateHosts } from "@audit/infrastructure/config"
import { Effect } from "effect"
import { makeTestDatabase, type TestDatabase } from "@audit/testkit/database"
import { addPerson, PASSWORD, type Person, setupWorkspace } from "@audit/testkit/fixtures"
import type { WorkspaceRole } from "@audit/domain/roles"

export interface TestServer {
  readonly origin: string
  readonly db: TestDatabase
  readonly running: RunningServer
  readonly owner: Person
  readonly ownerCookie: string
  /** Adds a member (through an invite, as the app does) and signs them in. */
  readonly addMember: (
    name: string,
    role?: WorkspaceRole,
  ) => Promise<{ readonly person: Person; readonly cookie: string }>
  /** Signs in by email with the test password; returns the cookie header. */
  readonly signIn: (email: string) => Promise<string>
  /** A request as whoever the cookie signs in (none: anonymous), from the app's origin. */
  readonly fetch: (
    method: string,
    path: string,
    cookie: string | null,
    body?: unknown,
    headers?: Readonly<Record<string, string>>,
  ) => Promise<Response>
  /**
   * Headers proving it is really the person of `cookie`, for one request that asks for it, such as
   * `components.manage` to enable a component or `roles.manage` to assign a role.
   */
  readonly proof: (cookie: string, action: string) => Promise<Readonly<Record<string, string>>>
  /** Builds the component in `dir` into the bundled folder and installs (or updates) it. */
  readonly install: (dir: string) => Promise<Response>
  /**
   * Turns the official component `id` on as the owner: installed from the bundled folder as the
   * component store does when the workspace has none, enabled when it has one that is off.
   */
  readonly enable: (id: string) => Promise<Response>
  /** Stops and starts the server on the same database, as a restart does. */
  readonly restart: () => Promise<void>
  readonly stop: () => Promise<void>
}

const freePort = (): number => {
  const probe = Bun.serve({ port: 0, fetch: () => new Response() })
  const port = probe.port ?? 0
  probe.stop(true)
  return port
}

/** Starts the server with `components` (component folders) installed. */
export const startTestServer = async (
  options: {
    readonly components?: ReadonlyArray<string>
    /**
     * Official components to turn on, by id (`calendar`, `assistant`, `graph`): installed from
     * the bundled folder as the component store does when the workspace has none, enabled when it
     * has one that is off. A component under test that is one of them goes here rather than in
     * `components`, which would build and install it under its folder's version.
     */
    readonly enable?: ReadonlyArray<string>
    readonly limits?: Partial<ComponentLimits>
    /**
     * Private addresses components may reach, as `COMPONENT_PRIVATE_HOSTS` lists them:
     * `<component>=<host>:<port>`, such as `assistant=127.0.0.1:11434`.
     */
    readonly privateHosts?: ReadonlyArray<string>
  } = {},
): Promise<TestServer> => {
  const db = await makeTestDatabase()
  await mkdir(db.config.componentsDir, { recursive: true })
  const port = freePort()
  const origin = `http://localhost:${port}`
  const config = {
    ...db.config,
    port,
    url: new URL(origin),
    componentPrivateHosts: await Effect.runPromise(
      parseComponentPrivateHosts((options.privateHosts ?? []).join(",")),
    ),
  }
  const serverOptions = {
    gracefulStopMs: 500,
    ...(options.limits === undefined ? {} : { componentLimits: options.limits }),
  }
  let running = await startServer(config, serverOptions)

  const fetchAs = (
    method: string,
    path: string,
    cookie: string | null,
    body?: unknown,
    headers: Readonly<Record<string, string>> = {},
  ) =>
    fetch(`${origin}${path}`, {
      method,
      headers: {
        origin,
        ...(cookie === null ? {} : { cookie }),
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        ...headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })

  const signIn = async (email: string) => {
    const response = await fetchAs("POST", "/api/auth/sign-in/email", null, {
      email,
      password: PASSWORD,
    })
    if (response.status !== 200) throw new Error(`Sign-in failed: ${response.status}`)
    return response.headers
      .getSetCookie()
      .map((value) => value.split(";")[0])
      .join("; ")
  }

  const proof = async (cookie: string, action: string) => {
    const response = await fetchAs("POST", "/api/auth/reauthenticate", cookie, {
      action,
      password: PASSWORD,
    })
    if (response.status !== 200) throw new Error(`Confirming ${action} failed: ${response.status}`)
    return { "reauth-proof": ((await response.json()) as { proof: string }).proof }
  }

  const owner = await setupWorkspace(db)
  const ownerCookie = await signIn(owner.email)

  /**
   * Installs a package of the bundled folder as the owner does: reviewed first, then installed
   * with every permission it asks for.
   */
  const installFile = async (file: string) => {
    const inspected = await fetchAs("POST", "/api/admin/components/inspect", ownerCookie, { file })
    if (inspected.status !== 200) return inspected
    const consent = (await inspected.json()) as {
      sha256: string
      permissions: ReadonlyArray<{ permission: string }>
    }
    return fetchAs(
      "POST",
      "/api/admin/components/install",
      ownerCookie,
      {
        file,
        sha256: consent.sha256,
        permissions: consent.permissions.map((entry) => entry.permission),
      },
      await proof(ownerCookie, "components.manage"),
    )
  }

  const install = async (dir: string) => {
    const built = await buildComponent({ dir, outDir: db.config.componentsDir })
    return installFile(built.file.slice(built.file.lastIndexOf("/") + 1))
  }

  const enable = async (id: string) => {
    const listed = (await (await fetchAs("GET", "/api/admin/components", ownerCookie)).json()) as {
      installed: ReadonlyArray<{ id: string; status: string }>
    }
    const present = listed.installed.some(
      (component) => component.id === id && component.status !== "uninstalled",
    )
    if (present) {
      return fetchAs(
        "POST",
        `/api/admin/components/${id}/enable`,
        ownerCookie,
        undefined,
        await proof(ownerCookie, "components.manage"),
      )
    }
    const official = (await (
      await fetchAs("GET", "/api/admin/components/official", ownerCookie)
    ).json()) as { components: ReadonlyArray<{ id: string; file: string }> }
    const entry = official.components.find((component) => component.id === id)
    if (entry === undefined) throw new Error(`${id} is not an official component of this build`)
    return installFile(entry.file)
  }

  for (const dir of options.components ?? []) {
    const response = await install(dir)
    if (response.status !== 200) {
      throw new Error(`Installing ${dir} failed: ${response.status} ${await response.text()}`)
    }
  }
  for (const id of options.enable ?? []) {
    const response = await enable(id)
    if (response.status !== 200) {
      throw new Error(`Enabling ${id} failed: ${response.status} ${await response.text()}`)
    }
  }

  return {
    origin,
    db,
    get running() {
      return running
    },
    owner,
    ownerCookie,
    addMember: async (name, role = "member") => {
      const person = await addPerson(db, owner, name, role)
      return { person, cookie: await signIn(person.email) }
    },
    signIn,
    proof,
    fetch: fetchAs,
    install,
    enable,
    restart: async () => {
      await running.stop()
      running = await startServer(config, serverOptions)
      await running.componentsStarted
    },
    stop: async () => {
      await running.stop()
      await db.drop()
    },
  }
}
