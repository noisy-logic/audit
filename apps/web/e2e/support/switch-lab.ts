/**
 * The provider-switch spec's servers, in a Bun process of their own (as `auth-lab.ts`, whose
 * helpers it shares): `bun e2e/support/switch-lab.ts <info file>`. Two app servers, each on its
 * own database, still signing in with the built-in provider; nothing is switched, the spec does
 * that through the page.
 *
 * - `password`: the bundled password-service component installed, its example service running.
 * - `oidc`: the bundled OpenID Connect component installed, the test issuer running.
 *
 * Control: `POST /oidc/sign-in` `{ email }` (who is signed in at the issuer).
 */
import { buildComponent } from "../../../../packages/component-sdk/src/build.ts"
import { Browser, freePort } from "../../../server/test/auth-helpers.ts"
import { type RunningServer, startServer } from "../../../server/src/main.ts"
import { makeTestDatabase, type TestDatabase } from "../../../../packages/testkit/src/database.ts"
import { addPerson, PASSWORD, setupWorkspace } from "../../../../packages/testkit/src/fixtures.ts"
import { randomBytes } from "node:crypto"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { createService } from "../../../../components/auth-password-api/example/service.ts"
import { startTheirIssuer } from "../../../../components/auth-oidc/test/their-issuer.ts"

const infoFile = process.argv[2]
if (infoFile === undefined) throw new Error("usage: bun e2e/support/switch-lab.ts <info file>")

const root = join(import.meta.dir, "../../../..")
const webDist = process.env.E2E_WEB_DIST ?? join(root, "apps/web/dist")
/** Their password at the service: not the app's own, so a sign-in shows which one answered. */
const THEIRS = "their-password-1"
const OIDC_CLIENT = "audit-e2e"
const OIDC_SECRET = "audit-e2e-client-secret"

let ready = false
const giveUp = (error: unknown) => {
  if (ready) return
  console.error("[switch-lab] could not start", error)
  process.exit(1)
}
process.on("uncaughtException", giveUp)
process.on("unhandledRejection", giveUp)

const databases: Array<TestDatabase> = []
const servers: Array<RunningServer> = []
const stops: Array<() => unknown> = []

const appServer = async (db: TestDatabase) => {
  const port = freePort()
  const origin = `http://127.0.0.1:${port}`
  servers.push(
    await startServer(
      { ...db.config, port, url: new URL(origin), webDist, authAllowPrivateUrls: true },
      { gracefulStopMs: 500 },
    ),
  )
  return origin
}

/** A workspace with its owner and a member, and the component in `dir` installed by the owner. */
const workspace = async (origin: string, db: TestDatabase, dir: string) => {
  const owner = await setupWorkspace(db)
  const member = await addPerson(db, owner, "Mo Member", "member")
  const browser = new Browser(origin)
  const signedIn = await browser.signIn(owner.email, PASSWORD)
  if (signedIn.status !== 200) throw new Error(`the owner did not sign in: ${signedIn.status}`)
  const built = await buildComponent({ dir: join(root, dir), outDir: db.config.componentsDir })
  const installed = await browser.installBundled(
    built.file,
    await browser.proof("components.manage", { password: PASSWORD }),
  )
  if (installed.status !== 200) {
    throw new Error(`installing ${dir}: ${installed.status} ${JSON.stringify(installed.body)}`)
  }
  return { owner: owner.email, member: member.email }
}

// --- The password service ------------------------------------------------------------------------

const passwordDb = await makeTestDatabase()
databases.push(passwordDb)
const passwordOrigin = await appServer(passwordDb)
const passwordPeople = await workspace(passwordOrigin, passwordDb, "components/auth-password-api")
const serviceSecret = randomBytes(32).toString("hex")
const hash = Bun.password.hashSync(THEIRS)
const service = createService({
  secret: serviceSecret,
  people: [passwordPeople.owner, passwordPeople.member].map((email, index) => ({
    id: `p-${index + 1}`,
    email,
    name: email,
    passwordHash: hash,
    active: true,
  })),
})
const theirService = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: service.fetch })
stops.push(() => theirService.stop(true))

// --- OpenID Connect ------------------------------------------------------------------------------

const oidcDb = await makeTestDatabase()
databases.push(oidcDb)
const oidcOrigin = await appServer(oidcDb)
const oidcPeople = await workspace(oidcOrigin, oidcDb, "components/auth-oidc")
const issuer = await startTheirIssuer(OIDC_CLIENT, OIDC_SECRET)
stops.push(() => issuer.stop())
for (const email of [oidcPeople.owner, oidcPeople.member]) issuer.add({ email })

// --- Control ---------------------------------------------------------------------------------------

const control = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch: async (request) => {
    const url = new URL(request.url)
    if (request.method === "POST" && url.pathname === "/oidc/sign-in") {
      const body = (await request.json()) as { email?: unknown }
      issuer.signIn(String(body.email))
      return new Response(null, { status: 204 })
    }
    return new Response("Not here", { status: 404 })
  },
})
stops.push(() => control.stop(true))

ready = true
writeFileSync(
  infoFile,
  JSON.stringify({
    control: `http://127.0.0.1:${control.port}`,
    appPassword: PASSWORD,
    theirPassword: THEIRS,
    password: {
      origin: passwordOrigin,
      people: passwordPeople,
      baseUrl: `http://127.0.0.1:${theirService.port}/audit`,
      secret: serviceSecret,
    },
    oidc: {
      origin: oidcOrigin,
      people: oidcPeople,
      issuer: issuer.issuer,
      clientId: OIDC_CLIENT,
      clientSecret: OIDC_SECRET,
    },
  }),
)
console.log(`[switch-lab] ready: ${infoFile}`)

const shutdown = async () => {
  for (const stop of stops) await stop()
  for (const server of servers) await server.stop()
  for (const db of databases) await db.drop()
  process.exit(0)
}
process.on("SIGTERM", () => void shutdown())
process.on("SIGINT", () => void shutdown())
