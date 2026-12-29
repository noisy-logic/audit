/**
 * Shared by the component tests: building packages from the probe fixture (or a variant of it),
 * signing in, and the owner's requests against a running server.
 */
import { expect } from "bun:test"
import { buildComponent } from "@audit/component-sdk/build"
import { PASSWORD } from "@audit/testkit/fixtures"
import { Redacted } from "effect"
import { cp, mkdtemp, readFile, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

export const PROBE_DIR = join(import.meta.dir, "fixtures/components/probe")

export const freePort = (): number => {
  const probe = Bun.serve({ port: 0, fetch: () => new Response() })
  const port = probe.port ?? 0
  probe.stop(true)
  return port
}

export const signIn = async (origin: string, email: string): Promise<string> => {
  const response = await fetch(`${origin}/api/auth/sign-in/email`, {
    method: "POST",
    headers: { "content-type": "application/json", origin },
    body: JSON.stringify({ email, password: PASSWORD }),
  })
  expect(response.status).toBe(200)
  return response.headers
    .getSetCookie()
    .map((value) => value.split(";")[0])
    .join("; ")
}

export interface Variant {
  /** Merged over the probe's manifest. */
  readonly manifest?: Record<string, unknown>
  /** Files to add or replace, by path inside the component folder. */
  readonly files?: Record<string, string>
}

/** Builds the probe, or a variant of it, into `outDir`; returns the zip's file name. */
export const buildProbe = async (outDir: string, variant: Variant = {}): Promise<string> => {
  const dir = await mkdtemp(join(tmpdir(), "audit-probe-"))
  await cp(PROBE_DIR, dir, { recursive: true })
  const manifest = JSON.parse(await readFile(join(dir, "audit-component.json"), "utf8")) as object
  await writeFile(
    join(dir, "audit-component.json"),
    JSON.stringify({ ...manifest, ...variant.manifest }, null, 2),
  )
  for (const [path, content] of Object.entries(variant.files ?? {})) {
    await Bun.write(join(dir, path), content)
  }
  const built = await buildComponent({ dir, outDir })
  return built.file.slice(built.file.lastIndexOf("/") + 1)
}

/** A server module whose `activate` (or import) throws. */
export const throwingServer = (where: "import" | "activate") =>
  where === "import"
    ? `throw new Error("broken at import")\nexport default { activate: async () => {} }\n`
    : `export default { activate: async () => { throw new Error("broken in activate") } }\n`

/** Polls `check` until it returns a value other than `undefined`, or fails after `ms`. */
export const eventually = async <A>(check: () => Promise<A | undefined>, ms = 15_000) => {
  const until = Date.now() + ms
  for (;;) {
    const value = await check()
    if (value !== undefined) return value
    if (Date.now() > until) throw new Error("timed out waiting")
    await Bun.sleep(100)
  }
}

/**
 * A fresh proof that the signed-in person is who they say (their password), for one `action`, as
 * the `Reauth-Proof` header.
 */
export const proofHeader = async (
  origin: string,
  cookie: string,
  action = "components.manage",
  password = PASSWORD,
): Promise<Record<string, string>> => {
  const response = await fetch(`${origin}/api/auth/reauthenticate`, {
    method: "POST",
    headers: { origin, cookie, "content-type": "application/json" },
    body: JSON.stringify({ action, password }),
  })
  if (!response.ok) return {}
  const { proof } = (await response.json()) as { proof: string }
  return { "reauth-proof": proof }
}

export const client = (origin: string) => {
  const call = (
    method: string,
    path: string,
    cookie: string | null,
    body?: unknown,
    extra: Record<string, string> = {},
  ) =>
    fetch(`${origin}${path}`, {
      method,
      headers: {
        origin,
        ...(cookie === null ? {} : { cookie }),
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        ...extra,
      },
      ...(body === undefined
        ? {}
        : { body: typeof body === "string" ? body : JSON.stringify(body) }),
    })
  return {
    get: (path: string, cookie: string | null) => call("GET", path, cookie),
    post: (path: string, cookie: string | null, body?: unknown, headers?: Record<string, string>) =>
      call("POST", path, cookie, body, headers),
    /** A POST confirmed with a fresh proof (`components.manage`). */
    confirmed: async (path: string, cookie: string, body?: unknown) =>
      call("POST", path, cookie, body, await proofHeader(origin, cookie)),
    /**
     * What installing the bundled `file` takes besides it, from its inspection: the hash and every
     * permission it asks for, accepted. A refused inspection gives a consent nothing matches.
     */
    consentFor: async (file: string, cookie: string) => {
      const response = await call("POST", "/api/admin/components/inspect", cookie, { file })
      if (!response.ok) return { sha256: "0".repeat(64), permissions: [] as string[] }
      const inspected = (await response.json()) as {
        sha256: string
        permissions: ReadonlyArray<{ permission: string }>
      }
      return {
        sha256: inspected.sha256,
        permissions: inspected.permissions.map((entry) => entry.permission),
      }
    },
    /** Installs (or updates to) the bundled `file` as the owner does: inspected, then accepted. */
    install: async (file: string, cookie: string) => {
      const consent = await client(origin).consentFor(file, cookie)
      return call(
        "POST",
        "/api/admin/components/install",
        cookie,
        { file, ...consent },
        await proofHeader(origin, cookie),
      )
    },
    /** Installs the official component `id` from the store's list, as the owner does. */
    installOfficial: async (id: string, cookie: string) => {
      const response = await call("GET", "/api/admin/components/official", cookie)
      const { components } = (await response.json()) as {
        components: ReadonlyArray<{ id: string; file: string }>
      }
      const entry = components.find((component) => component.id === id)
      if (entry === undefined) throw new Error(`${id} is not in the store`)
      return client(origin).install(entry.file, cookie)
    },
    put: (path: string, cookie: string | null, body?: unknown) => call("PUT", path, cookie, body),
    patch: (path: string, cookie: string | null, body?: unknown) =>
      call("PATCH", path, cookie, body),
    delete: (path: string, cookie: string | null) => call("DELETE", path, cookie),
  }
}

/** A component of its own: `server` is the server module's source, with no imports. */
export const buildCustom = (
  outDir: string,
  id: string,
  server: string,
  manifest: Record<string, unknown> = {},
  files: Record<string, string> = {},
) =>
  buildProbe(outDir, {
    manifest: {
      id,
      name: id,
      web: undefined,
      style: undefined,
      migrations: undefined,
      csp: undefined,
      contributes: undefined,
      permissionsPolicy: undefined,
      ...manifest,
    },
    files: { "src/server.ts": server, ...files },
  })

export interface ServerProcess {
  readonly origin: string
  readonly process: Bun.Subprocess<"ignore", "pipe", "pipe">
  /** Ends it at once, as a crash or `kill -9` would: no shutdown runs. */
  readonly crash: () => Promise<void>
}

/**
 * `audit serve` in a process of its own, ready once `/readyz` answers. `env` is added to the
 * server's environment; the component code it runs reads it as the server does.
 */
export const spawnServer = async (
  config: {
    readonly databaseUrl: Redacted.Redacted
    readonly secretKey: Redacted.Redacted
    readonly dataDir: string
    readonly componentsDir: string
    readonly webDist: string
  },
  env: Record<string, string> = {},
): Promise<ServerProcess> => {
  const port = freePort()
  const origin = `http://localhost:${port}`
  const process = Bun.spawn(["bun", join(import.meta.dir, "../src/cli.ts"), "serve"], {
    env: {
      ...Bun.env,
      AUDIT_URL: origin,
      PORT: String(port),
      DATABASE_URL: Redacted.value(config.databaseUrl),
      AUDIT_SECRET_KEY: Redacted.value(config.secretKey),
      DATA_DIR: config.dataDir,
      COMPONENTS_DIR: config.componentsDir,
      WEB_DIST: config.webDist,
      LOG_LEVEL: "error",
      ...env,
    },
    stdout: "pipe",
    stderr: "pipe",
  })
  const deadline = Date.now() + 30_000
  while (
    (await fetch(`${origin}/readyz`).then(
      (response) => response.status,
      () => 0,
    )) !== 200
  ) {
    if (Date.now() > deadline || process.exitCode !== null) {
      process.kill()
      throw new Error(`serve did not start: ${await new Response(process.stderr).text()}`)
    }
    await Bun.sleep(100)
  }
  return {
    origin,
    process,
    crash: async () => {
      process.kill("SIGKILL")
      await process.exited
    },
  }
}
