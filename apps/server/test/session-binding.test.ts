/**
 * Sessions through the real server: core's session is bound to the browser's network and user
 * agent with better-auth-scjwt's `dynamic` rule, the built-in provider's own cookie keeps its
 * scjwt binding, and every entry point must see the same signals for one browser.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { makeTestDatabase, type TestDatabase } from "@audit/testkit/database"
import { PASSWORD, type Person, setupWorkspace } from "@audit/testkit/fixtures"
import { CLIENT_IP_HEADER } from "@audit/application/auth/cookies"
import { type RunningServer, startServer } from "../src/main.ts"

const HOME = "203.0.113.10"
const TRAIN = "198.51.100.77"
const CHROME = "Mozilla/5.0 (X11; Linux x86_64) Chrome/150.0.0.0"
const NEXT_CHROME = "Mozilla/5.0 (X11; Linux x86_64) Chrome/151.0.0.0"

let db: TestDatabase
let running: RunningServer | undefined
let owner: Person
let origin = ""

const freePort = (): number => {
  const probe = Bun.serve({ port: 0, fetch: () => new Response() })
  const port = probe.port ?? 0
  probe.stop(true)
  return port
}

beforeAll(async () => {
  db = await makeTestDatabase()
  const port = freePort()
  origin = `http://localhost:${port}`
  // Behind one trusted proxy, so a test can move the browser to another network.
  running = await startServer(
    { ...db.config, port, url: new URL(origin), trustProxy: true, trustProxyHops: 1 },
    { gracefulStopMs: 500 },
  )
  owner = await setupWorkspace(db)
}, 60_000)

afterAll(async () => {
  await running?.stop()
  await db?.drop()
})

interface Device {
  readonly ip: string
  readonly userAgent: string
}
const laptop: Device = { ip: HOME, userAgent: CHROME }

const deviceHeaders = (device: Device) => ({
  origin,
  "x-forwarded-for": device.ip,
  "user-agent": device.userAgent,
})

const cookieOf = (response: Response) =>
  response.headers
    .getSetCookie()
    .map((value) => value.split(";")[0])
    .join("; ")

/** Signs in as Chromium does on a fetch: with `Sec-CH-UA-Platform`. */
const signIn = async (device: Device) => {
  const response = await fetch(`${origin}/api/auth/sign-in/email`, {
    method: "POST",
    headers: {
      ...deviceHeaders(device),
      "content-type": "application/json",
      "sec-ch-ua-platform": '"Linux"',
    },
    body: JSON.stringify({ email: owner.email, password: PASSWORD }),
  })
  expect(response.status).toBe(200)
  const cookie = cookieOf(response)
  const providerCookie = cookie
    .split("; ")
    .filter((pair) => !pair.startsWith("audit_session="))
    .join("; ")
  return { cookie, providerCookie }
}

const me = async (cookie: string, device: Device, extra: Record<string, string> = {}) =>
  (await fetch(`${origin}/api/me`, { headers: { ...deviceHeaders(device), cookie, ...extra } }))
    .status

/** Subscribes over `/rpc` without client hints, as browsers do, and says whether it was accepted. */
const subscribes = async (cookie: string, device: Device) => {
  const socket = new WebSocket(`${origin.replace("http", "ws")}/rpc`, {
    headers: { ...deviceHeaders(device), cookie },
  } as Bun.WebSocketOptions)
  const outcome = Promise.withResolvers<"hello" | "refused">()
  socket.addEventListener("open", () =>
    socket.send(
      JSON.stringify({
        _tag: "Request",
        id: "1",
        tag: "realtime.subscribe",
        payload: { scopes: ["workspace"] },
        headers: [],
      }),
    ),
  )
  socket.addEventListener("message", (message) => {
    const data = JSON.parse(String(message.data)) as { _tag: string }
    if (data._tag === "Chunk") outcome.resolve("hello")
    if (data._tag === "Exit") outcome.resolve("refused")
  })
  socket.addEventListener("close", () => outcome.resolve("refused"))
  try {
    return await outcome.promise
  } finally {
    socket.close()
  }
}

describe("device-bound sessions", () => {
  test("a sign-in works on fetches, sockets and downloads, which send different headers", async () => {
    const { cookie } = await signIn(laptop)
    // Core's own cookie, an opaque token; the built-in provider keeps its signed JWT.
    expect(cookie).toMatch(/(^|; )audit_session=[\w-]{43}(;|$)/)
    expect(cookie).toMatch(/session_token=[\w-]+\.[\w-]+\.[\w-]+/)
    expect(await me(cookie, laptop, { "sec-ch-ua-platform": '"Linux"' })).toBe(200)
    // Service worker requests and downloads leave the platform out.
    expect(await me(cookie, laptop)).toBe(200)
    expect(await subscribes(cookie, laptop)).toBe("hello")
    // The file routes resolve the session themselves: 404 is past authentication.
    const file = await fetch(`${origin}/files/${Bun.randomUUIDv7()}`, {
      headers: { ...deviceHeaders(laptop), cookie },
    })
    expect(file.status).toBe(404)
  })

  test("moving to another network keeps the session and re-binds it there", async () => {
    const { cookie } = await signIn(laptop)
    const onTrain = { ...laptop, ip: TRAIN }
    expect(await me(cookie, onTrain)).toBe(200)
    expect(await subscribes(cookie, onTrain)).toBe("hello")
    // Bound to the new network now, so the browser may update there.
    expect(await me(cookie, { ip: TRAIN, userAgent: NEXT_CHROME })).toBe(200)
  })

  test("a cookie replayed from another network and browser is refused, and the owner stays in", async () => {
    const { cookie } = await signIn(laptop)
    const thief: Device = { ip: TRAIN, userAgent: "curl/8.9.1" }
    expect(await me(cookie, thief)).toBe(401)
    expect(await subscribes(cookie, thief)).toBe("refused")
    expect(await me(cookie, laptop)).toBe(200)
  })

  test("a client cannot claim the owner's address with a header", async () => {
    const { cookie } = await signIn(laptop)
    const thief: Device = { ip: TRAIN, userAgent: "curl/8.9.1" }
    expect(await me(cookie, thief, { [CLIENT_IP_HEADER]: HOME })).toBe(401)
  })

  test("the provider's own cookie is no session for the app, nor a bearer token", async () => {
    const { providerCookie } = await signIn(laptop)
    expect(await me(providerCookie, laptop)).toBe(401)
    const jwt = providerCookie.match(/session_token=([^;]+)/)?.[1] ?? ""
    expect(await me("", laptop, { authorization: `Bearer ${jwt}` })).toBe(401)
  })

  test("the provider's pages refuse a copied cookie pair from another device", async () => {
    const { cookie } = await signIn(laptop)
    const page = (device: Device) =>
      fetch(`${origin}/api/auth/builtin/passkey/list-user-passkeys`, {
        headers: { ...deviceHeaders(device), cookie },
      }).then((response) => response.status)
    expect(await page(laptop)).toBe(200)
    expect(await page({ ip: TRAIN, userAgent: "curl/8.9.1" })).toBe(401)
  })

  test("revoking other sessions refuses their cookies at once", async () => {
    const other = await signIn({ ip: TRAIN, userAgent: NEXT_CHROME })
    const { cookie } = await signIn(laptop)
    const revoked = await fetch(`${origin}/api/auth/sessions/revoke-others`, {
      method: "POST",
      headers: { ...deviceHeaders(laptop), cookie },
    })
    expect(revoked.status).toBe(204)
    expect(await me(other.cookie, { ip: TRAIN, userAgent: NEXT_CHROME })).toBe(401)
    expect(await me(cookie, laptop)).toBe(200)
  })
})
