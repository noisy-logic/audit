/**
 * The sign-in spec's servers, in a Bun process of their own (Playwright runs specs in Node, and
 * these are the server's and the components' Bun test helpers): `bun e2e/support/auth-lab.ts
 * <info file>`. Each app server has its own database and serves the built web app; once all
 * listen, the info file gets their addresses, the people who may sign in and the port of a small
 * control server that changes what the providers answer.
 *
 * - `fake`: the testkit's fake provider (mail and password, a second step, a redirect that can be
 *   refused, confirming by password), and the same database in recovery mode (`recovery`).
 * - `password`: the bundled password-service component against its example service, which can be
 *   taken down; it resets passwords on a page of its own (`resetUrl`).
 * - `oidc`: the bundled OpenID Connect component against the test issuer, signing out there too.
 * - `better`: the bundled Better Auth component against a real Better Auth server, whose own
 *   session the app offers to continue with.
 *
 * Control: `POST /fake` `{ down?, redirectError? }`; `GET /fake/authorize?url=&email=` answers the
 * app callback the fake's sign-in page would send the browser to; `POST /password` `{ mode }`
 * ("normal" | "down"); `POST /oidc/sign-in` `{ email }` (who is signed in at the issuer);
 * `POST /better/session` `{ email }` answers their session cookie for that person; `POST
 * /fake/server-code` `{ email }` a code as `audit auth reauth-code` prints it; `GET
 * /totp?secret=` the current code of an authenticator app.
 */
// By path: the web app does not depend on these packages, only this helper of its spec does.
import { issueServerCode } from "../../../../packages/application/src/auth/reauth.ts"
import { buildComponent } from "../../../../packages/component-sdk/src/build.ts"
import {
  Browser,
  callbackPath,
  freePort,
  switchProvider,
} from "../../../server/test/auth-helpers.ts"
import { type RunningServer, startServer } from "../../../server/src/main.ts"
import { makeTestDatabase, type TestDatabase } from "../../../../packages/testkit/src/database.ts"
import { makeFakeProvider } from "../../../../packages/testkit/src/fake-provider.ts"
import {
  addPerson,
  PASSWORD,
  type Person,
  runAs,
  setupWorkspace,
  system,
} from "../../../../packages/testkit/src/fixtures.ts"
import { randomBytes } from "node:crypto"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { createService, totpAt } from "../../../../components/auth-password-api/example/service.ts"
import { startTheirServer } from "../../../../components/auth-better-auth/test/their-server.ts"
import { startTheirIssuer } from "../../../../components/auth-oidc/test/their-issuer.ts"

const infoFile = process.argv[2]
if (infoFile === undefined) throw new Error("usage: bun e2e/support/auth-lab.ts <info file>")

const root = join(import.meta.dir, "../../../..")
/** The built web app; the end-to-end run says where, as it may test the one inside an image. */
const webDist = process.env.E2E_WEB_DIST ?? join(root, "apps/web/dist")
/** Their password, at every provider: not the app's own, so a sign-in shows which one answered. */
const THEIRS = "their-password-1"
const TOTP_SECRET = "JBSWY3DPEHPK3PXP"
const OIDC_CLIENT = "audit-e2e"
const OIDC_SECRET = "audit-e2e-client-secret"

// The servers log an unhandled error and go on, as they should. A lab that cannot start would so
// wait for ever: until it is ready, the first one ends it.
let ready = false
const giveUp = (error: unknown) => {
  if (ready) return
  console.error("[auth-lab] could not start", error)
  process.exit(1)
}
process.on("uncaughtException", giveUp)
process.on("unhandledRejection", giveUp)

const databases: Array<TestDatabase> = []
const servers: Array<RunningServer> = []
const stops: Array<() => unknown> = []

/** An app server on its own database, serving the built interface on the loopback address. */
const appServer = async (
  db: TestDatabase,
  options: Parameters<typeof startServer>[1] & { readonly recovery?: boolean } = {},
) => {
  const port = freePort()
  const origin = `http://127.0.0.1:${port}`
  const { recovery, ...rest } = options
  servers.push(
    await startServer(
      {
        ...db.config,
        port,
        url: new URL(origin),
        webDist,
        // Their servers listen on the loopback address too.
        authAllowPrivateUrls: true,
        authRecovery: recovery === true,
      },
      { gracefulStopMs: 500, ...rest },
    ),
  )
  return origin
}

/** A workspace with its owner, a member and someone with a second step; the owner signed in. */
const workspace = async (origin: string, db: TestDatabase) => {
  const owner = await setupWorkspace(db)
  const member = await addPerson(db, owner, "Mo Member", "member")
  const twoStep = await addPerson(db, owner, "Tia Totp", "member")
  const browser = new Browser(origin)
  const signedIn = await browser.signIn(owner.email, PASSWORD)
  if (signedIn.status !== 200) throw new Error(`the owner did not sign in: ${signedIn.status}`)
  return { owner, member, twoStep, browser }
}

const fail = (what: string, answer: { status: number; body: unknown }) => {
  throw new Error(`${what}: ${answer.status} ${JSON.stringify(answer.body)}`)
}

/** Installs the bundled component in `dir` as the owner. */
const install = async (db: TestDatabase, browser: Browser, dir: string) => {
  const built = await buildComponent({ dir: join(root, dir), outDir: db.config.componentsDir })
  const installed = await browser.installBundled(
    built.file,
    await browser.proof("components.manage", { password: PASSWORD }),
  )
  if (installed.status !== 200) fail(`installing ${dir}`, installed)
}

/** Switches to `provider`, tested with the owner; refused answers stop the lab. */
const activate = async (
  browser: Browser,
  provider: string,
  settings: Record<string, unknown>,
  test: { _tag: "Credentials"; email: string; password: string } | null,
  confirm: () => Promise<Record<string, string>>,
) => {
  if (test === null) return
  const switched = await switchProvider(browser, provider, {
    settings,
    linkByEmail: true,
    test,
    confirm,
  })
  if (switched.tested.status !== 200) fail(`testing ${provider}`, switched.tested)
  if (switched.activated.status !== 204) fail(`activating ${provider}`, switched.activated)
}

const people = (set: { owner: Person; member: Person; twoStep: Person }) => ({
  owner: set.owner.email,
  member: set.member.email,
  twoStep: set.twoStep.email,
})

// --- The fake provider, and its database in recovery mode ---------------------------------------

const fakeDb = await makeTestDatabase()
databases.push(fakeDb)
const fake = makeFakeProvider({ id: "fake", redirect: true, reauthenticate: true })
const fakeOrigin = await appServer(fakeDb, { authProviders: [fake.provider] })
const fakeSet = await workspace(fakeOrigin, fakeDb)
fake.add({ subject: "f-owner", email: fakeSet.owner.email, password: THEIRS })
fake.add({ subject: "f-member", email: fakeSet.member.email, password: THEIRS })
fake.add({ subject: "f-two", email: fakeSet.twoStep.email, password: THEIRS, totp: "246810" })
// Known to the provider, but nobody in the workspace: linking by address finds no one.
fake.add({ subject: "f-stranger", email: "stranger@example.test", password: THEIRS })
await activate(
  fakeSet.browser,
  "fake",
  { issuer: "https://idp.fake.example" },
  { _tag: "Credentials", email: fakeSet.owner.email, password: THEIRS },
  () => fakeSet.browser.proof("auth.settings", { password: PASSWORD }),
)
const recoveryOrigin = await appServer(fakeDb, {
  authProviders: [fake.provider],
  recovery: true,
})

// --- The password service ------------------------------------------------------------------------

const passwordDb = await makeTestDatabase()
databases.push(passwordDb)
const passwordOrigin = await appServer(passwordDb)
const passwordSet = await workspace(passwordOrigin, passwordDb)
await install(passwordDb, passwordSet.browser, "components/auth-password-api")
const serviceSecret = randomBytes(32).toString("hex")
const hash = Bun.password.hashSync(THEIRS)
const service = createService({
  secret: serviceSecret,
  people: [passwordSet.owner, passwordSet.member, passwordSet.twoStep].map((person, index) => ({
    id: `p-${index + 1}`,
    email: person.email,
    name: person.email,
    passwordHash: hash,
    active: true,
    ...(person === passwordSet.twoStep ? { totpSecret: TOTP_SECRET } : {}),
  })),
})
let serviceMode: "normal" | "down" = "normal"
const theirService = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch: (request) =>
    serviceMode === "down"
      ? new Response("Down for maintenance", { status: 503 })
      : service.fetch(request),
})
stops.push(() => theirService.stop(true))
await activate(
  passwordSet.browser,
  "auth-password-api",
  {
    baseUrl: `http://127.0.0.1:${theirService.port}/audit`,
    secret: serviceSecret,
    secondStep: true,
    sessionCheck: true,
    signOut: true,
    resetUrl: "https://accounts.example.test/reset",
  },
  { _tag: "Credentials", email: passwordSet.owner.email, password: THEIRS },
  () => passwordSet.browser.proof("auth.settings", { password: PASSWORD }),
)

// --- OpenID Connect ------------------------------------------------------------------------------

const oidcDb = await makeTestDatabase()
databases.push(oidcDb)
const oidcOrigin = await appServer(oidcDb)
const oidcSet = await workspace(oidcOrigin, oidcDb)
await install(oidcDb, oidcSet.browser, "components/auth-oidc")
const issuer = await startTheirIssuer(OIDC_CLIENT, OIDC_SECRET)
stops.push(() => issuer.stop())
for (const person of [oidcSet.owner, oidcSet.member, oidcSet.twoStep]) {
  issuer.add({ email: person.email })
}
{
  // The owner's test sign-in goes through the issuer, as the browser would.
  const proof = () => oidcSet.browser.proof("auth.settings", { password: PASSWORD })
  const saved = await oidcSet.browser.json<{ digest: string }>(
    "PUT",
    "/api/auth/providers/auth-oidc/settings",
    {
      settings: {
        issuer: issuer.issuer,
        clientId: OIDC_CLIENT,
        clientSecret: OIDC_SECRET,
        buttonLabel: "Sign in with Acme",
        signOutThere: true,
      },
      linkByEmail: true,
    },
    await proof(),
  )
  if (saved.status !== 200) fail("saving auth-oidc", saved)
  issuer.signIn(oidcSet.owner.email)
  const started = await oidcSet.browser.json<{ url: string }>("POST", "/api/auth/redirect/start", {
    purpose: "test",
    provider: "auth-oidc",
    returnTo: "/",
  })
  if (started.status !== 200) fail("starting the test sign-in", started)
  const authorized = await fetch(started.body.url, { redirect: "manual" })
  const back = new URL(authorized.headers.get("location") ?? "")
  const tested = await oidcSet.browser.send("GET", `${back.pathname}${back.search}`)
  if (!(tested.headers.get("location") ?? "").endsWith("#test=ok")) {
    throw new Error(`the OpenID Connect test sign-in failed: ${tested.headers.get("location")}`)
  }
  const activated = await oidcSet.browser.json(
    "POST",
    "/api/auth/providers/auth-oidc/activate",
    { digest: saved.body.digest },
    await proof(),
  )
  if (activated.status !== 204) fail("activating auth-oidc", activated)
}

// --- Better Auth ---------------------------------------------------------------------------------

const betterDb = await makeTestDatabase()
databases.push(betterDb)
const betterOrigin = await appServer(betterDb)
const betterSet = await workspace(betterOrigin, betterDb)
await install(betterDb, betterSet.browser, "components/auth-better-auth")
const their = startTheirServer()
stops.push(() => their.stop())
their.trusted.push(betterOrigin)
for (const person of [betterSet.owner, betterSet.member, betterSet.twoStep]) {
  await their.addPerson(person.email, THEIRS)
}
const betterTotp = await their.enableTotp(betterSet.twoStep.email, THEIRS)
await activate(
  betterSet.browser,
  "auth-better-auth",
  {
    baseUrl: their.url,
    sessionCookie: "better-auth.session_token",
    sharedSession: true,
    siteName: "Acme",
    resetUrl: "https://acme.example.test/forgot-password",
  },
  { _tag: "Credentials", email: betterSet.owner.email, password: THEIRS },
  () => betterSet.browser.proof("auth.settings", { password: PASSWORD }),
)
// Turned on once the owner's test sign-in is done: confirming it is them then needs the code.
const betterOwnerTotp = await their.enableTotp(betterSet.owner.email, THEIRS)

// --- Control ---------------------------------------------------------------------------------------

const control = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch: async (request) => {
    const url = new URL(request.url)
    const body =
      request.method === "POST" ? ((await request.json()) as Record<string, unknown>) : {}
    switch (`${request.method} ${url.pathname}`) {
      case "POST /fake":
        if (typeof body.down === "boolean") fake.control.down = body.down
        if ("redirectError" in body) {
          fake.control.redirectError =
            typeof body.redirectError === "string" ? body.redirectError : null
        }
        return new Response(null, { status: 204 })
      case "GET /fake/authorize": {
        const authorization = url.searchParams.get("url") ?? ""
        const query = fake.authorize(authorization, url.searchParams.get("email") ?? "")
        if (query === null) return new Response("unknown there", { status: 404 })
        const target = new URL(authorization).searchParams.get("redirect_uri") ?? ""
        return Response.json({
          location: `${new URL(target).origin}${callbackPath(authorization)}?${query}`,
        })
      }
      case "POST /password":
        serviceMode = body.mode === "down" ? "down" : "normal"
        return new Response(null, { status: 204 })
      case "POST /oidc/sign-in":
        issuer.signIn(String(body.email))
        return new Response(null, { status: 204 })
      case "POST /better/session": {
        const response = await fetch(`${their.api}/sign-in/email`, {
          method: "POST",
          headers: { "content-type": "application/json", origin: their.url },
          body: JSON.stringify({ email: body.email, password: THEIRS }),
        })
        const cookie = response.headers
          .getSetCookie()
          .map((header) => header.split(";")[0] ?? "")
          .find((pair) => pair.startsWith("better-auth.session_token="))
        if (cookie === undefined) return new Response("no session", { status: 500 })
        return Response.json({ value: cookie.slice(cookie.indexOf("=") + 1) })
      }
      case "POST /fake/server-code": {
        const person = [fakeSet.owner, fakeSet.member, fakeSet.twoStep].find(
          (candidate) => candidate.email === body.email,
        )
        if (person === undefined) return new Response("nobody", { status: 404 })
        const issued = await runAs(fakeDb, system)(issueServerCode(person.userId))
        return Response.json({ code: issued.code })
      }
      case "GET /totp":
        return Response.json({
          code: totpAt(
            url.searchParams.get("secret") ?? TOTP_SECRET,
            Math.floor(Date.now() / 30_000),
          ),
        })
      default:
        return new Response("Not here", { status: 404 })
    }
  },
})
stops.push(() => control.stop(true))

ready = true
writeFileSync(
  infoFile,
  JSON.stringify({
    control: `http://127.0.0.1:${control.port}`,
    password: THEIRS,
    totpSecret: TOTP_SECRET,
    fake: {
      origin: fakeOrigin,
      recovery: recoveryOrigin,
      people: people(fakeSet),
      totp: "246810",
    },
    passwordService: { origin: passwordOrigin, people: people(passwordSet) },
    oidc: { origin: oidcOrigin, issuer: issuer.issuer, people: people(oidcSet) },
    better: {
      origin: betterOrigin,
      their: their.url,
      people: people(betterSet),
      totpSecret: betterTotp,
      ownerTotpSecret: betterOwnerTotp,
    },
  }),
)
console.log(`[auth-lab] ready: ${infoFile}`)

const shutdown = async () => {
  for (const stop of stops) await stop()
  for (const server of servers) await server.stop()
  for (const db of databases) await db.drop()
  process.exit(0)
}
process.on("SIGTERM", () => void shutdown())
process.on("SIGINT", () => void shutdown())
