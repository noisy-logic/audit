/**
 * `bun run test:component-binary`: the compiled server runs components. Compiles `audit` with
 * `bun build --compile`, builds the probe test component, the documentation's example, Mail,
 * Calendar, the assistant and the graph into a COMPONENTS_DIR, starts the binary on a throwaway
 * database (which adopts Calendar, the assistant and the graph), sets the owner's password through
 * the one-time link `create-owner` prints, installs the probe, the example and Mail through the
 * API, enables Calendar, the assistant and the graph and calls one route of each: the assistant,
 * with no provider, answers that there is no AI. The web halves of the probe (plain DOM, with a
 * chunk and a stylesheet) and of the example (Solid and the kit) are fetched as the app fetches
 * them. Everything is removed afterwards. Exits 0 when everything answers as expected, 1
 * otherwise.
 */
import { buildComponent } from "../packages/component-sdk/src/build.ts"
import { RUNTIME_KEY } from "../packages/component-sdk/src/shared.ts"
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

  step("build the probe, the example, mail, calendar, assistant and graph components")
  const probe = await buildComponent({
    dir: join(root, "apps/server/test/fixtures/components/probe"),
    outDir: components,
  })
  const example = await buildComponent({
    dir: join(root, "docs/components/example"),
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

  /** Installs the bundled `file` of component `id`; what `path`, one of its routes, answers. */
  const installAndCall = async (id: string, file: string, path: string) => {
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

  /** Installs the official component `id` from the store's list; what its `path` answers. */
  const installOfficial = async (id: string, path: string) => {
    const listed = await expectStatus(
      await fetch(`${origin}/api/admin/components/official`, { headers: { cookie } }),
      200,
      "listing the official components",
    )
    const { components: official } = (await listed.json()) as {
      components: ReadonlyArray<{ id: string; file: string; status: string | null }>
    }
    const entry = official.find((component) => component.id === id)
    // A workspace made by create-owner chose none of them.
    if (entry === undefined || entry.status !== null) {
      throw new Error(`unexpected store entry for ${id}: ${JSON.stringify(entry)}`)
    }
    return installAndCall(id, entry.file, path)
  }

  const info = JSON.parse(await installAndCall("probe", basename(probe.file), "/info")) as Record<
    string,
    unknown
  >
  if (info.id !== "probe" || info.version !== probe.manifest.version) {
    throw new Error(`unexpected answer: ${JSON.stringify(info)}`)
  }
  const greeting = JSON.parse(
    await installAndCall("hello", basename(example.file), "/greeting"),
  ) as { text?: unknown }
  if (typeof greeting.text !== "string" || !greeting.text.startsWith("Hello, ")) {
    throw new Error(`unexpected answer: ${JSON.stringify(greeting)}`)
  }

  step("load the web halves of the probe and the example as the app does")
  const enabled = (await (
    await expectStatus(
      await fetch(`${origin}/api/components`, { headers: { cookie } }),
      200,
      "listing the enabled components",
    )
  ).json()) as ReadonlyArray<{ id: string; web: string | null; style: string | null }>
  /** A file of a component's package as the browser gets it: its text, checked as served. */
  const served = async (path: string, type: string) => {
    const response = await expectStatus(
      await fetch(new URL(path, origin), { headers: { cookie } }),
      200,
      `GET ${path}`,
    )
    if (!response.headers.get("content-type")?.startsWith(type))
      throw new Error(`${path} is served as ${response.headers.get("content-type")}`)
    if (response.headers.get("x-content-type-options") !== "nosniff")
      throw new Error(`${path} is served without nosniff`)
    return response.text()
  }
  const webOf = (id: string) => {
    const entry = enabled.find((component) => component.id === id)
    if (entry?.web == null) throw new Error(`${id} is listed without its web bundle`)
    return entry
  }
  const probeWeb = webOf("probe")
  const probeCode = await served(probeWeb.web!, "text/javascript")
  // Its note page is a chunk beside `web.js`, imported relatively.
  const chunk = /chunks\/[\w.-]+\.js/.exec(probeCode)?.[0]
  if (chunk === undefined) throw new Error("the probe's bundle names no chunk")
  await served(new URL(`./${chunk}`, new URL(probeWeb.web!, origin)).pathname, "text/javascript")
  if (probeWeb.style === null) throw new Error("the probe is listed without its stylesheet")
  await served(probeWeb.style, "text/css")
  // Solid and the kit's button come from the app, not from a copy inside the bundle.
  // Its page and the shims it shares with the entry are chunks beside `web.js`.
  const exampleWeb = new URL(webOf("hello").web!, origin)
  const exampleEntry = await served(exampleWeb.pathname, "text/javascript")
  const exampleChunks = await Promise.all(
    [...new Set(exampleEntry.match(/chunks\/[\w.-]+\.js/g) ?? [])].map((path) =>
      served(new URL(`./${path}`, exampleWeb).pathname, "text/javascript"),
    ),
  )
  const exampleCode = [exampleEntry, ...exampleChunks].join("\n")
  if (!exampleCode.includes(RUNTIME_KEY))
    throw new Error("the example's bundle does not read the app's modules")
  for (const shared of ["solid-js", "@audit/kit/button"])
    if (!exampleCode.includes(JSON.stringify(shared)))
      throw new Error(`the example's bundle does not take ${shared} from the app`)
  // Reads Mail's own table, so its migrations and grants are in place.
  const accounts = await installAndCall("mail", basename(mail.file), "/accounts")
  const listed = JSON.parse(accounts) as { accounts?: unknown }
  if (!Array.isArray(listed.accounts) || listed.accounts.length > 0) {
    throw new Error(`unexpected answer: ${accounts}`)
  }
  // Official, and none of them on a workspace no one chose them for: installed from the store.
  const calendars = await installOfficial("calendar", "/calendars")
  if (calendars !== "[]") throw new Error(`unexpected answer: ${calendars}`)
  // On, it has no provider.
  const availability = JSON.parse(await installOfficial("assistant", "/availability")) as {
    available?: unknown
    reason?: unknown
  }
  if (availability.available !== false || availability.reason !== "off") {
    throw new Error(`unexpected answer: ${JSON.stringify(availability)}`)
  }
  // It knows core's node types.
  const graphTypes = JSON.parse(await installOfficial("graph", "/types")) as { types?: unknown }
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
