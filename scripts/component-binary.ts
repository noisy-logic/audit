/**
 * `bun run test:component-binary`: the compiled server runs components. Compiles `audit` with
 * `bun build --compile`, builds the probe test component, Mail, Calendar, the assistant and the
 * graph into a COMPONENTS_DIR, starts the binary on a throwaway database (which adopts Calendar,
 * the assistant and the graph), sets the owner's password through the one-time link
 * `create-owner` prints, installs the probe and Mail through the API, enables Calendar, the
 * assistant and the graph and calls one route of each: the assistant, with no provider, answers
 * that there is no AI. Everything is removed afterwards. Exits 0 when the routes answer as expected, 1 otherwise.
 */
import { buildComponent, type BuiltPackage } from "../packages/component-sdk/src/build.ts"
import { basename, join } from "node:path"
import {
  appEnv,
  createDatabase,
  databaseName,
  databaseUrl,
  dropDatabase,
  freePort,
  removeDir,
  root,
  step,
  tempDir,
} from "./ops-lib.ts"

const PASSWORD = "component binary drill password"
const database = databaseName("component_bin")
const dirs: string[] = []
let server: Bun.Subprocess<"ignore", "pipe", "pipe"> | undefined
let failed = false

const run = async (binary: string, args: string[], env: Record<string, string>) => {
  const proc = Bun.spawn([binary, ...args], { env, stdout: "pipe", stderr: "pipe" })
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])
  if (code !== 0) throw new Error(`audit ${args.join(" ")} exited with ${code}: ${stderr}`)
  return stdout
}

const expectStatus = async (response: Response, status: number, what: string) => {
  if (response.status !== status) {
    throw new Error(`${what}: ${response.status} ${await response.text()}`)
  }
  return response
}

try {
  const work = await tempDir("component-bin")
  dirs.push(work)
  const binary = join(work, "audit")
  const components = join(work, "components")

  step("compile the server")
  const compiled = Bun.spawnSync(
    ["bun", "build", "--compile", "apps/server/src/cli.ts", "--outfile", binary],
    { cwd: root, stdout: "inherit", stderr: "inherit" },
  )
  if (compiled.exitCode !== 0) throw new Error("bun build --compile failed")

  step("build the probe, mail, calendar, assistant and graph components")
  const probe = await buildComponent({
    dir: join(root, "apps/server/test/fixtures/components/probe"),
    outDir: components,
  })
  const mail = await buildComponent({ dir: join(root, "components/mail"), outDir: components })
  await buildComponent({ dir: join(root, "components/calendar"), outDir: components })
  await buildComponent({ dir: join(root, "components/assistant"), outDir: components })
  await buildComponent({ dir: join(root, "components/graph"), outDir: components })

  await createDatabase(database)
  const port = freePort()
  const origin = `http://127.0.0.1:${port}`
  const env = {
    ...appEnv({ database: databaseUrl(database), dataDir: join(work, "data"), port }),
    MIGRATIONS_DIR: join(root, "packages/db/drizzle"),
    WEB_DIST: join(work, "web"),
    COMPONENTS_DIR: components,
  }

  step("start the binary")
  server = Bun.spawn([binary, "serve"], { env, stdout: "pipe", stderr: "pipe" })
  const deadline = Date.now() + 60_000
  for (;;) {
    if (server.exitCode !== null) throw new Error(`serve exited with ${server.exitCode}`)
    const ready = await fetch(`${origin}/readyz`).then(
      (response) => response.status === 200,
      () => false,
    )
    if (ready) break
    if (Date.now() > deadline) throw new Error("the binary did not become ready")
    await Bun.sleep(250)
  }

  step("create the owner")
  const output = await run(binary, ["create-owner", "--email", "owner@example.test"], env)
  const token = new URL(output.match(/https?:\/\/\S+/)?.[0] ?? "").searchParams.get("token")
  if (token === null) throw new Error(`create-owner printed no link: ${output}`)
  const json = { "content-type": "application/json", origin }
  await expectStatus(
    await fetch(`${origin}/api/auth/password-reset`, {
      method: "POST",
      headers: json,
      body: JSON.stringify({ token, password: PASSWORD }),
    }),
    204,
    "setting the owner's password",
  )
  const signedIn = await expectStatus(
    await fetch(`${origin}/api/auth/sign-in/email`, {
      method: "POST",
      headers: json,
      body: JSON.stringify({ email: "owner@example.test", password: PASSWORD }),
    }),
    200,
    "signing in",
  )
  const cookie = signedIn.headers
    .getSetCookie()
    .map((value) => value.split(";")[0])
    .join("; ")

  /** A fresh proof that the owner is who they say, for managing components. */
  const proof = async () => {
    const confirmed = await expectStatus(
      await fetch(`${origin}/api/auth/reauthenticate`, {
        method: "POST",
        headers: { ...json, cookie },
        body: JSON.stringify({ action: "components.manage", password: PASSWORD }),
      }),
      200,
      "confirming it is the owner",
    )
    return ((await confirmed.json()) as { proof: string }).proof
  }

  /** What `path`, one of component `id`'s routes, answers. */
  const call = async (id: string, path: string) => {
    const response = await expectStatus(
      await fetch(`${origin}/api/components/${id}${path}`, { headers: { cookie } }),
      200,
      `GET /api/components/${id}${path}`,
    )
    return JSON.stringify(await response.json())
  }

  /** Installs a package and returns what `path`, one of its routes, answers. */
  const installAndCall = async (built: BuiltPackage, path: string) => {
    const { id } = built.manifest
    const file = basename(built.file)
    step(`install ${file} through the API and call its ${path}`)
    const inspected = await expectStatus(
      await fetch(`${origin}/api/admin/components/inspect`, {
        method: "POST",
        headers: { ...json, cookie },
        body: JSON.stringify({ file }),
      }),
      200,
      `inspecting ${id}`,
    )
    const consent = (await inspected.json()) as {
      sha256: string
      permissions: ReadonlyArray<{ permission: string }>
    }
    await expectStatus(
      await fetch(`${origin}/api/admin/components/install`, {
        method: "POST",
        headers: { ...json, cookie, "reauth-proof": await proof() },
        body: JSON.stringify({
          file,
          sha256: consent.sha256,
          permissions: consent.permissions.map((entry) => entry.permission),
        }),
      }),
      200,
      `installing ${id}`,
    )
    return call(id, path)
  }

  const info = JSON.parse(await installAndCall(probe, "/info")) as Record<string, unknown>
  if (info.id !== "probe" || info.version !== probe.manifest.version) {
    throw new Error(`unexpected answer: ${JSON.stringify(info)}`)
  }
  // Reads Mail's own table, so its migrations and grants are in place.
  const accounts = await installAndCall(mail, "/accounts")
  const listed = JSON.parse(accounts) as { accounts?: unknown }
  if (!Array.isArray(listed.accounts) || listed.accounts.length > 0) {
    throw new Error(`unexpected answer: ${accounts}`)
  }
  // Adopted at start and disabled, as on any workspace that never used a calendar.
  step("enable the adopted calendar and list its calendars")
  await expectStatus(
    await fetch(`${origin}/api/admin/components/calendar/enable`, {
      method: "POST",
      headers: { origin, cookie, "reauth-proof": await proof() },
    }),
    200,
    "enabling calendar",
  )
  const calendars = await call("calendar", "/calendars")
  if (calendars !== "[]") throw new Error(`unexpected answer: ${calendars}`)
  // Adopted at start and disabled, as on any workspace that never used AI; on, it has no provider.
  step("enable the adopted assistant and ask whether there is AI")
  await expectStatus(
    await fetch(`${origin}/api/admin/components/assistant/enable`, {
      method: "POST",
      headers: { origin, cookie, "reauth-proof": await proof() },
    }),
    200,
    "enabling the assistant",
  )
  const availability = JSON.parse(await call("assistant", "/availability")) as {
    available?: unknown
    reason?: unknown
  }
  if (availability.available !== false || availability.reason !== "off") {
    throw new Error(`unexpected answer: ${JSON.stringify(availability)}`)
  }
  // Adopted at start and off, as on any database set up after it: on, it knows core's node types.
  step("enable the adopted graph and ask for its node types")
  await expectStatus(
    await fetch(`${origin}/api/admin/components/graph/enable`, {
      method: "POST",
      headers: { origin, cookie, "reauth-proof": await proof() },
    }),
    200,
    "enabling the graph",
  )
  const graphTypes = JSON.parse(await call("graph", "/types")) as { types?: unknown }
  if (!Array.isArray(graphTypes.types) || !graphTypes.types.includes("doc")) {
    throw new Error(`unexpected answer: ${JSON.stringify(graphTypes)}`)
  }
  console.log(
    "probe, mail, calendar, the assistant and the graph answered from the compiled binary",
  )
} catch (error) {
  failed = true
  console.error(error instanceof Error ? error.message : String(error))
  // Its output ends when it does: stop it first, or this waits forever.
  server?.kill()
  if (server !== undefined) console.error(await new Response(server.stderr).text().catch(() => ""))
} finally {
  server?.kill()
  await server?.exited
  await dropDatabase(database).catch(() => undefined)
  for (const dir of dirs) await removeDir(dir)
}

process.exit(failed ? 1 : 0)
