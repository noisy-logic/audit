/**
 * `bun run e2e`: builds the web app, starts the server on a fresh database, runs the Playwright
 * suite in apps/web against it, and tears everything down. Arguments after `--` go to
 * `playwright test`. Exits with Playwright's exit code.
 *
 * With `E2E_IMAGE=<image>`, the server is that container image (host networking) instead of the
 * source tree, so CI can run the suite against the image it is about to publish.
 */
import { SQL } from "bun"
import { chmod, cp, mkdtemp, symlink } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { buildComponent } from "../packages/component-sdk/src/build.ts"
import { startMailCapture, type MailCapture } from "./e2e-mail.ts"

const root = join(import.meta.dir, "..")
const webDir = join(root, "apps/web")
const serverDir = join(root, "apps/server")
/** Server the throwaway databases are created on; `E2E_DATABASE_URL` picks another than `db:up`. */
const adminUrl = process.env.E2E_DATABASE_URL ?? "postgres://audit:audit@127.0.0.1:5432/audit"
const databaseUrl = (name: string) => {
  const url = new URL(adminUrl)
  url.pathname = `/${name}`
  return url.href
}
const secretKey = "dev-only-secret-key-change-me-0123456789abcdef"
const setupToken = `e2e-setup-${crypto.randomUUID()}`
const databaseName = `audit_e2e_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`
const image = process.env.E2E_IMAGE || undefined
const containerName = `audit-e2e-${databaseName}`
const mailDatabaseName = `${databaseName}_mail`
const mailOwnerEmail = "owner@e2e.test"

const log = (message: string) => console.log(`[e2e] ${message}`)

/**
 * The bundled components the server offers: the probe test component, one that fails when it
 * starts, for the components spec, Mail with its test seam, and Calendar, the assistant and the
 * graph, whose data the server adopts at start.
 */
const buildComponents = async (): Promise<string> => {
  const out = await mkdtemp(join(tmpdir(), "audit-e2e-components-"))
  await buildComponent({ dir: join(serverDir, "test/fixtures/components/probe"), outDir: out })
  const broken = await mkdtemp(join(tmpdir(), "audit-e2e-broken-"))
  await Bun.write(
    join(broken, "audit-component.json"),
    JSON.stringify({
      manifestVersion: 2,
      id: "broken",
      name: "Broken",
      version: "1.0.0",
      description: "Fails when it starts, for the end-to-end tests.",
      engines: { audit: ">=2.0.0 <4" },
      server: "server.js",
      permissions: [],
    }),
  )
  await Bun.write(
    join(broken, "src/server.ts"),
    `export default { activate: async () => { throw new Error("broken on purpose") } }\n`,
  )
  await buildComponent({ dir: broken, outDir: out })
  await buildMail(out)
  await buildGitHub(out)
  await buildComponent({ dir: join(root, "components/calendar"), outDir: out })
  await buildComponent({ dir: join(root, "components/assistant"), outDir: out })
  await buildComponent({ dir: join(root, "components/graph"), outDir: out })
  // The image runs as its own user, and `mkdtemp` folders are closed to others.
  await chmod(out, 0o755)
  return out
}

/** Where the mail spec's IMAP and SMTP servers write their ports once they listen. */
const mailPortsDir = await mkdtemp(join(tmpdir(), "audit-e2e-mail-ports-"))
await chmod(mailPortsDir, 0o755)
const mailPortsFile = join(mailPortsDir, "ports.json")

/**
 * Mail, for the mail spec. Its server talks to the spec's IMAP and SMTP servers on loopback, which
 * the host refuses by design, so this build (and only this one) has the seam of
 * `components/mail/test/server.test.ts`: an entry passing `createMailServer` a fixed DNS table
 * under the same public-address rule, a `dial` to the loopback ports the spec writes to
 * `mailPortsFile`, and the test certificate. The package's own entry passes none of them.
 */
const buildMail = async (out: string) => {
  const mail = join(root, "components/mail")
  const dir = await mkdtemp(join(tmpdir(), "audit-e2e-mail-"))
  await cp(join(mail, "audit-component.json"), join(dir, "audit-component.json"))
  await cp(join(mail, "migrations"), join(dir, "migrations"), { recursive: true })
  await cp(join(mail, "src/web"), join(dir, "src/web"), { recursive: true })
  await cp(join(mail, "src/web.tsx"), join(dir, "src/web.tsx"))
  await cp(join(mail, "src/style.css"), join(dir, "src/style.css"))
  // The copied web sources resolve their packages from the component's own folder.
  await symlink(join(mail, "node_modules"), join(dir, "node_modules"))
  const cert = await Bun.file(join(mail, "test/fixtures/cert.pem")).text()
  await Bun.write(
    join(dir, "src/server.ts"),
    `import { readFileSync } from "node:fs"
import { createMailServer } from ${JSON.stringify(join(mail, "src/mail.ts"))}
import { isPublicAddress } from ${JSON.stringify(join(root, "packages/infrastructure/src/address.ts"))}
const MAIL_ADDRESS = "203.0.113.10"
const dns = { "imap.mail.test": [MAIL_ADDRESS], "smtp.mail.test": [MAIL_ADDRESS] }
export default createMailServer({
  ca: [${JSON.stringify(cert)}],
  timings: { undoMs: 3000, idleDebounceMs: 50 },
  net: {
    resolvePublic: async (name) => {
      const addresses = dns[name.toLowerCase()]
      if (addresses === undefined) throw Object.assign(new Error(name + " does not resolve"), { code: "unresolved" })
      if (!addresses.every(isPublicAddress)) throw Object.assign(new Error(name + " is private"), { code: "not_public" })
      return addresses
    },
  },
  dial: (address, port) => {
    const ports = JSON.parse(readFileSync(${JSON.stringify(mailPortsFile)}, "utf8"))
    return address === MAIL_ADDRESS && ports[port] !== undefined
      ? { host: "127.0.0.1", port: ports[port] }
      : { host: address, port }
  },
})
`,
  )
  await buildComponent({ dir, outDir: out })
}

/** Where the GitHub spec's fake GitHub writes its address once it listens. */
const githubFile = join(mailPortsDir, "github.json")

/**
 * GitHub, for the GitHub spec. Its server talks to the spec's fake GitHub (the one of the
 * component's own tests) for the Enterprise host `github.e2e.test` only, which never resolves, so
 * no request leaves for github.com. Only this build has the seam: the package's entry passes no
 * transport. The browser's visits to that host are played by the spec.
 */
const buildGitHub = async (out: string) => {
  const github = join(root, "components/github")
  const dir = await mkdtemp(join(tmpdir(), "audit-e2e-github-"))
  await cp(join(github, "audit-component.json"), join(dir, "audit-component.json"))
  await cp(join(github, "migrations"), join(dir, "migrations"), { recursive: true })
  await cp(join(github, "src/style.css"), join(dir, "src/style.css"))
  // The web half as it ships: its imports resolve from the package's own folder.
  await Bun.write(
    join(dir, "src/web.tsx"),
    `export { default } from ${JSON.stringify(join(github, "src/web.tsx"))}\n`,
  )
  await Bun.write(
    join(dir, "src/server.ts"),
    `import { readFileSync } from "node:fs"
import { createGitHubServer } from ${JSON.stringify(join(github, "src/github.ts"))}
export default createGitHubServer({
  timings: { webhookQuietMs: 60_000 },
  transport: async (host, url, init) => {
    if (host !== "github.e2e.test") throw new Error(host + " is not reachable in the end-to-end tests")
    const { origin } = JSON.parse(readFileSync(${JSON.stringify(githubFile)}, "utf8"))
    const real = new URL(url)
    const headers = new Headers(init.headers)
    headers.set("x-fake-host", real.hostname)
    return fetch(origin + real.pathname + real.search, { ...init, headers, redirect: "manual" })
  },
})
`,
  )
  await buildComponent({ dir, outDir: out })
}

const runToEnd = async (cmd: string[], cwd: string, env?: Record<string, string>) => {
  const proc = Bun.spawn(cmd, {
    cwd,
    env: env === undefined ? process.env : { ...process.env, ...env },
    stdout: "inherit",
    stderr: "inherit",
  })
  return proc.exited
}

const freePort = () => {
  const probe = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("") })
  const port = probe.port
  probe.stop(true)
  return port
}

const createDatabase = async (name = databaseName) => {
  const admin = new SQL(adminUrl)
  try {
    await admin.unsafe(`CREATE DATABASE ${name}`)
  } finally {
    await admin.close()
  }
}

const dropDatabase = async (name = databaseName) => {
  const admin = new SQL(adminUrl)
  try {
    await admin.unsafe(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`)
  } finally {
    await admin.close()
  }
}

const waitForServer = async (url: string, server: Bun.Subprocess) => {
  const deadline = Date.now() + 60_000
  while (Date.now() < deadline) {
    if (server.exitCode !== null) throw new Error(`server exited with code ${server.exitCode}`)
    try {
      const response = await fetch(`${url}/api/setup`)
      if (response.ok) return
    } catch {
      // not listening yet
    }
    await Bun.sleep(300)
  }
  throw new Error(`server did not become ready at ${url} within 60s`)
}

let server: Bun.Subprocess | undefined
let exitCode = 1
let serverLog = ""
let mailServer: Bun.Subprocess | undefined
let mailCapture: MailCapture | undefined
let mailEnv: Record<string, string> = {}

type Io = "inherit" | "pipe" | ReturnType<typeof Bun.file>

/**
 * Runs `audit <args>` from the source tree, or from the image (host networking, so it reaches the
 * dev Postgres and the local mail capture) when E2E_IMAGE is set. `name` names the container so
 * long-running servers can be stopped with `docker stop`.
 */
const spawnAudit = (
  args: ReadonlyArray<string>,
  env: Record<string, string>,
  io: { readonly stdout: Io; readonly stderr: Io; readonly name?: string },
) =>
  image === undefined
    ? Bun.spawn(["bun", "src/cli.ts", ...args], {
        cwd: serverDir,
        env: { ...process.env, ...env, WEB_DIST: "../web/dist" },
        stdout: io.stdout,
        stderr: io.stderr,
      })
    : Bun.spawn(
        [
          "docker",
          "run",
          "--rm",
          ...(io.name === undefined ? [] : ["--name", io.name]),
          "--network",
          "host",
          ...Object.entries(env).flatMap(([key, value]) => ["-e", `${key}=${value}`]),
          // The test components and the mail spec's ports, at the paths they have here.
          ...[env.COMPONENTS_DIR, mailPortsDir].flatMap((path) =>
            path === undefined ? [] : ["-v", `${path}:${path}:ro`],
          ),
          image,
          ...args,
        ],
        { stdout: io.stdout, stderr: io.stderr },
      )

/** The web app inside the image, copied out: what the specs' own servers serve then. */
const webFilesOf = async (from: string): Promise<string> => {
  const out = await mkdtemp(join(tmpdir(), "audit-e2e-web-"))
  const holder = `${containerName}-web`
  if ((await runToEnd(["docker", "create", "--name", holder, from], root)) !== 0)
    throw new Error(`could not open ${from}`)
  try {
    if ((await runToEnd(["docker", "cp", `${holder}:/app/web/dist/.`, out], root)) !== 0)
      throw new Error(`${from} ships no web app`)
  } finally {
    await runToEnd(["docker", "rm", holder], root)
  }
  return out
}

const stopAudit = async (proc: Bun.Subprocess, name: string) => {
  if (image === undefined) proc.kill()
  else await runToEnd(["docker", "stop", "--time", "30", name], root)
  await proc.exited
}

try {
  if (image === undefined) {
    log("building web app")
    const buildCode = await runToEnd(["bun", "run", "build:web"], root)
    if (buildCode !== 0) throw new Error(`build:web failed with code ${buildCode}`)
  } else {
    // The specs install test packages instead, so check that the image ships the real ones.
    const shipped = await new Response(
      Bun.spawn(["docker", "run", "--rm", "--entrypoint", "ls", image, "/app/components"], {
        stdout: "pipe",
      }).stdout,
    ).text()
    if (!/^mail-.*\.zip$/m.test(shipped)) throw new Error(`the image ships no Mail: ${shipped}`)
  }

  log(`creating database ${databaseName}`)
  await createDatabase()

  const port = freePort()
  const url = `http://127.0.0.1:${port}`
  const modelPort = freePort()
  const logDir = await mkdtemp(join(tmpdir(), "audit-e2e-"))
  serverLog = join(logDir, "server.log")
  const serverEnv: Record<string, string> = {
    COMPONENTS_DIR: await buildComponents(),
    AUDIT_URL: url,
    PORT: String(port),
    DATABASE_URL: databaseUrl(databaseName),
    AUDIT_SECRET_KEY: secretKey,
    SETUP_TOKEN: setupToken,
    // Members of the specs join from addresses of their own (`join` in `e2e/helpers.ts`).
    TRUST_PROXY: "true",
    // The assistant specs' mock provider listens on 127.0.0.1, at the one port listed for it.
    COMPONENT_PRIVATE_HOSTS: `assistant=127.0.0.1:${modelPort}`,
  }

  log(`starting ${image ?? "server"} at ${url} (log: ${serverLog})`)
  server = spawnAudit(["serve"], serverEnv, {
    stdout: Bun.file(serverLog),
    stderr: Bun.file(serverLog),
    name: containerName,
  })
  await waitForServer(url, server)
  log("server ready")

  // SMTP path: a second server on its own database sends through the capture.
  {
    mailCapture = startMailCapture()
    const mailPort = freePort()
    const mailUrl = `http://127.0.0.1:${mailPort}`
    const mailServerEnv: Record<string, string> = {
      ...serverEnv,
      AUDIT_URL: mailUrl,
      PORT: String(mailPort),
      DATABASE_URL: databaseUrl(mailDatabaseName),
      SMTP_URL: mailCapture.smtpUrl,
      MAIL_FROM: "audit@e2e.test",
    }
    await createDatabase(mailDatabaseName)
    const migrateCode = await spawnAudit(["migrate"], mailServerEnv, {
      stdout: "inherit",
      stderr: "inherit",
    }).exited
    if (migrateCode !== 0) throw new Error(`mail server migrate failed with code ${migrateCode}`)
    const owner = spawnAudit(
      [
        "create-owner",
        "--email",
        mailOwnerEmail,
        "--name",
        "Olivia Owner",
        "--workspace",
        "E2E Mail Workspace",
      ],
      mailServerEnv,
      { stdout: "pipe", stderr: "inherit" },
    )
    const ownerOut = await new Response(owner.stdout as ReadableStream).text()
    if ((await owner.exited) !== 0) throw new Error("create-owner failed for the mail server")
    const resetUrl = /https?:\/\/\S+/.exec(ownerOut)?.[0]
    if (resetUrl === undefined) throw new Error("create-owner printed no set-password link")
    const mailLog = join(logDir, "mail-server.log")
    mailServer = spawnAudit(["serve"], mailServerEnv, {
      stdout: Bun.file(mailLog),
      stderr: Bun.file(mailLog),
      name: `${containerName}-mail`,
    })
    await waitForServer(mailUrl, mailServer)
    mailEnv = {
      E2E_MAIL_BASE_URL: mailUrl,
      E2E_MAIL_OWNER_RESET_URL: resetUrl,
      E2E_MAIL_CAPTURE_URL: mailCapture.messagesUrl,
    }
  }

  log("running playwright")
  exitCode = await runToEnd(
    ["bunx", "--bun", "playwright", "test", ...process.argv.slice(2)],
    webDir,
    {
      E2E_BASE_URL: url,
      E2E_MODEL_PORT: String(modelPort),
      E2E_SETUP_TOKEN: setupToken,
      // For specs that seed more than the API can write in reasonable time (`chat-perf`).
      E2E_SERVER_DATABASE_URL: databaseUrl(databaseName),
      E2E_MAIL_PORTS_FILE: mailPortsFile,
      E2E_GITHUB_FILE: githubFile,
      E2E_WEB_DIST: image === undefined ? join(webDir, "dist") : await webFilesOf(image),
      ...mailEnv,
    },
  )
} catch (error) {
  console.error(`[e2e] ${error instanceof Error ? error.message : String(error)}`)
  exitCode = 1
} finally {
  if (server !== undefined) await stopAudit(server, containerName)
  if (mailServer !== undefined) await stopAudit(mailServer, `${containerName}-mail`)
  mailCapture?.stop()
  try {
    await dropDatabase()
  } catch (error) {
    console.error(`[e2e] could not drop ${databaseName}: ${String(error)}`)
    exitCode = 1
  }
  try {
    await dropDatabase(mailDatabaseName)
  } catch (error) {
    console.error(`[e2e] could not drop ${mailDatabaseName}: ${String(error)}`)
    exitCode = 1
  }
  log(
    exitCode === 0
      ? `passed; database ${databaseName} dropped`
      : `failed with exit code ${exitCode}; server log: ${serverLog}`,
  )
}

process.exit(exitCode)
