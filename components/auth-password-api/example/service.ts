/**
 * A complete password service for the `auth-password-api` component: what a company writes in
 * front of its own user store. Copy it, replace `people` with your database and keep the checks.
 *
 * Run it on its own: `AUDIT_SHARED_SECRET=… PEOPLE_FILE=people.json PORT=8787 bun service.ts`,
 * with `people.json` a list of `{ id, email, name, passwordHash, active, totpSecret? }`
 * (`passwordHash` from `Bun.password.hash`). In the app, the address of the service is then
 * `https://<where it runs>` and the shared secret the same value.
 *
 * What it must do, all of it here:
 * 1. Check every request's signature, its time (5 minutes either way) and that its request id is
 *    new; otherwise answer `401 {"error":"signature"}` and nothing else.
 * 2. Sign every answer, so the app knows the yes, the no and the `ended` came from here; an
 *    unsigned refusal or 404 is what a proxy would send, and the app takes it as unavailable.
 * 3. Answer `/check` with a stable `id` that never changes for the person (not the address).
 * 4. Limit the second step itself: a challenge ends after 5 wrong codes, and each code is
 *    accepted once. The app also locks the account after 5 wrong codes, from any address; these
 *    limits hold for the service whoever else calls it.
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto"

export interface Person {
  /** Your stable id for the person: never reused, never their address. */
  readonly id: string
  email: string
  readonly name: string
  passwordHash: string
  /** False once the account ended: they can no longer sign in, and their sessions end. */
  active: boolean
  /** Base32 secret of their authenticator app, when they use a second step. */
  totpSecret?: string
}

const MAX_SKEW_SECONDS = 300
const CHALLENGE_MS = 5 * 60_000
const WRONG_CODES_PER_CHALLENGE = 5

const hmac = (secret: string, text: string) =>
  `v1=${createHmac("sha256", secret).update(text).digest("hex")}`

const same = (a: string, b: string) =>
  a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b))

const base32 = (value: string) => {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"
  let bits = ""
  for (const char of value.replace(/=+$/, "").toUpperCase()) {
    bits += alphabet.indexOf(char).toString(2).padStart(5, "0")
  }
  const bytes: Array<number> = []
  for (let index = 0; index + 8 <= bits.length; index += 8) {
    bytes.push(Number.parseInt(bits.slice(index, index + 8), 2))
  }
  return Buffer.from(bytes)
}

/** The authenticator app's code for `secret` at 30-second step `step` (RFC 6238). */
export const totpAt = (secret: string, step: number) => {
  const counter = Buffer.alloc(8)
  counter.writeBigUInt64BE(BigInt(step))
  const digest = createHmac("sha1", base32(secret)).update(counter).digest()
  const offset = digest[digest.length - 1]! & 0xf
  return String((digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, "0")
}

/** The 30-second step `code` belongs to, one either side of now; undefined for none. */
const totpStep = (secret: string, code: string) => {
  const now = Math.floor(Date.now() / 30_000)
  return [now - 1, now, now + 1].find((step) => same(totpAt(secret, step), code))
}

export const createService = (options: {
  readonly secret: string
  readonly people: Array<Person>
}) => {
  const { secret, people } = options
  /** Request ids seen in the last 10 minutes: a copied request is refused. */
  const seen = new Map<string, number>()
  /** Second steps in progress: challenge → person, deadline and wrong codes so far. */
  const challenges = new Map<
    string,
    { readonly id: string; readonly until: number; wrong: number }
  >()
  /** Per person, the last time step a code was accepted at: a code works once. */
  const usedSteps = new Map<string, number>()
  /** Sessions this service handed out: session → person. */
  const sessions = new Map<string, string>()
  // Compared against when nobody has the address, so an unknown address takes as long.
  const unknownHash = Bun.password.hashSync(randomBytes(16).toString("hex"))

  const signedIn = (person: Person, secondStep: boolean) => {
    const session = randomBytes(16).toString("hex")
    sessions.set(session, person.id)
    return {
      status: "ok",
      id: person.id,
      email: person.email,
      emailVerified: true,
      name: person.name,
      mfa: secondStep,
      session,
    }
  }

  const routes: Record<string, (body: Record<string, unknown>) => Promise<object>> = {
    "/check": async ({ email, password, id }) => {
      // With an id the person confirms it is them: their password, whatever their address now.
      const person =
        typeof id === "string"
          ? people.find((candidate) => candidate.id === id)
          : people.find(
              (candidate) =>
                typeof email === "string" &&
                candidate.email.toLowerCase() === email.trim().toLowerCase(),
            )
      const right = await Bun.password.verify(
        typeof password === "string" ? password : "",
        person?.passwordHash ?? unknownHash,
      )
      if (person === undefined || !right) return { status: "invalid" }
      if (!person.active) return { status: "ended" }
      if (person.totpSecret !== undefined) {
        const challenge = randomBytes(24).toString("hex")
        challenges.set(challenge, { id: person.id, until: Date.now() + CHALLENGE_MS, wrong: 0 })
        return { status: "second_step", id: person.id, challenge, methods: ["totp"] }
      }
      return signedIn(person, false)
    },
    "/second-step": async ({ challenge, method, code }) => {
      const pending = typeof challenge === "string" ? challenges.get(challenge) : undefined
      const person = people.find((candidate) => candidate.id === pending?.id)
      if (pending === undefined || pending.until < Date.now() || person === undefined) {
        return { status: "invalid" }
      }
      if (!person.active) return { status: "ended" }
      const step =
        method === "totp" && typeof code === "string" && person.totpSecret !== undefined
          ? totpStep(person.totpSecret, code)
          : undefined
      if (step === undefined || step <= (usedSteps.get(person.id) ?? -1)) {
        pending.wrong++
        if (pending.wrong >= WRONG_CODES_PER_CHALLENGE) challenges.delete(challenge as string)
        return { status: "invalid" }
      }
      usedSteps.set(person.id, step)
      challenges.delete(challenge as string)
      return signedIn(person, true)
    },
    "/session": async ({ id, session }) => {
      const person = people.find((candidate) => candidate.id === id)
      const live = typeof session === "string" && sessions.get(session) === id
      return { status: person?.active === true && live ? "active" : "ended" }
    },
    "/sign-out": async ({ session }) => {
      if (typeof session === "string") sessions.delete(session)
      return {}
    },
  }

  const fetch = async (request: Request): Promise<Response> => {
    const url = new URL(request.url)
    // The last segment: the service may sit under a prefix such as /audit.
    const path = url.pathname.slice(url.pathname.lastIndexOf("/"))
    const route = routes[path]
    if (request.method !== "POST" || route === undefined) return new Response(null, { status: 404 })

    const raw = await request.text()
    const timestamp = request.headers.get("audit-timestamp") ?? ""
    const requestId = request.headers.get("audit-request-id") ?? ""
    const signature = request.headers.get("audit-signature") ?? ""
    const now = Date.now()
    for (const [old, until] of seen) if (until < now) seen.delete(old)
    const fresh = Math.abs(now / 1000 - Number(timestamp)) <= MAX_SKEW_SECONDS
    if (
      !fresh ||
      !/^[0-9a-f]{32}$/.test(requestId) ||
      seen.has(requestId) ||
      !same(signature, hmac(secret, `${timestamp}\n${requestId}\n${path}\n${raw}`))
    ) {
      return Response.json({ error: "signature" }, { status: 401 })
    }
    seen.set(requestId, now + 2 * MAX_SKEW_SECONDS * 1000)

    let body: Record<string, unknown>
    try {
      body = JSON.parse(raw) as Record<string, unknown>
    } catch {
      return new Response(null, { status: 400 })
    }
    const answer = JSON.stringify(await route(body))
    return new Response(answer, {
      headers: {
        "content-type": "application/json",
        "audit-signature": hmac(secret, `${requestId}\n${answer}`),
      },
    })
  }

  return { fetch, sessions }
}

if (import.meta.main) {
  const secret = process.env.AUDIT_SHARED_SECRET ?? ""
  if (secret.length < 32) throw new Error("Set AUDIT_SHARED_SECRET to at least 32 characters")
  const people = (await Bun.file(process.env.PEOPLE_FILE ?? "people.json").json()) as Array<Person>
  const server = Bun.serve({
    port: Number(process.env.PORT ?? 8787),
    fetch: createService({ secret, people }).fetch,
  })
  console.log(`Password service on ${server.url}`)
}
