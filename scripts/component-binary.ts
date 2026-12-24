/**
 * `bun run test:component-binary`: the compiled server runs a component. Compiles `audit` with
 * `bun build --compile`, builds the probe test component into a COMPONENTS_DIR, starts the binary
 * on a throwaway database, sets the owner's password through the one-time link `create-owner`
 * prints, installs the probe through the API and calls one of its routes. Everything is removed
 * afterwards. Exits 0 when the route answers as the probe does, 1 otherwise.
 */
import { buildComponent } from "../packages/component-sdk/src/build.ts"
import { join } from "node:path"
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

  step("build the probe component")
  const built = await buildComponent({
    dir: join(root, "apps/server/test/fixtures/components/probe"),
    outDir: components,
  })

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
    await fetch(`${origin}/api/auth/reset-password`, {
      method: "POST",
      headers: json,
      body: JSON.stringify({ token, newPassword: PASSWORD }),
    }),
    200,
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

  step(`install ${built.file.slice(built.file.lastIndexOf("/") + 1)} through the API`)
  await expectStatus(
    await fetch(`${origin}/api/admin/components/install`, {
      method: "POST",
      headers: { ...json, cookie },
      body: JSON.stringify({ file: `probe-${built.manifest.version}.zip`, password: PASSWORD }),
    }),
    200,
    "installing the probe",
  )

  step("call a route of the component")
  const info = await expectStatus(
    await fetch(`${origin}/api/components/probe/info`, { headers: { cookie } }),
    200,
    "GET /api/components/probe/info",
  )
  const body = (await info.json()) as { id?: string; version?: string }
  if (body.id !== "probe" || body.version !== built.manifest.version) {
    throw new Error(`unexpected answer: ${JSON.stringify(body)}`)
  }
  console.log(`probe ${body.version} answered from the compiled binary`)
} catch (error) {
  failed = true
  console.error(error instanceof Error ? error.message : String(error))
  if (server !== undefined) console.error(await new Response(server.stderr).text().catch(() => ""))
} finally {
  server?.kill()
  await server?.exited
  await dropDatabase(database).catch(() => undefined)
  for (const dir of dirs) await removeDir(dir)
}

process.exit(failed ? 1 : 0)
