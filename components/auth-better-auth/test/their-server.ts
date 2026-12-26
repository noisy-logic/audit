/**
 * A company's own Better Auth server, in the test process: email and password, two-factor, the
 * admin plugin (bans), and better-auth-scjwt in any of its modes and placements, on a memory
 * database. Its trusted origins can change while it runs.
 */
import { betterAuth } from "better-auth"
import { memoryAdapter } from "better-auth/adapters/memory"
import { admin, twoFactor } from "better-auth/plugins"
import { scjwt } from "better-auth-scjwt"
import { createHmac } from "node:crypto"

export interface TheirOptions {
  readonly scjwt?: { readonly mode: "strict" | "dynamic" | "loose"; readonly header?: boolean }
  readonly basePath?: string
}

const SECRET = "their-better-auth-secret-of-at-least-32-chars"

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

/** The current code of an authenticator app set up with `secret` (base32). */
export const totp = (secret: string) => {
  const counter = Buffer.alloc(8)
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)))
  const digest = createHmac("sha1", base32(secret)).update(counter).digest()
  const offset = digest[digest.length - 1]! & 0xf
  return String((digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, "0")
}

export const startTheirServer = (options: TheirOptions = {}) => {
  const trusted: Array<string> = []
  const tables: Record<string, Array<Record<string, unknown>>> = {
    user: [],
    session: [],
    account: [],
    verification: [],
    twoFactor: [],
  }
  let handler: (request: Request) => Promise<Response> = async () =>
    new Response(null, { status: 503 })
  /** What answers in Better Auth's place, as a proxy, a firewall or a maintenance page would. */
  let instead: ((request: Request) => Response) | null = null
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (request) => (instead === null ? handler(request) : instead(request)),
  })
  const url = `http://127.0.0.1:${server.port}`
  const basePath = options.basePath ?? "/api/auth"
  const auth = betterAuth({
    baseURL: url,
    basePath,
    secret: SECRET,
    database: memoryAdapter(tables),
    emailAndPassword: { enabled: true },
    trustedOrigins: async () => [url, ...trusted],
    advanced: {
      // Better Auth skips its origin check under NODE_ENV=test unless told otherwise.
      disableOriginCheck: false,
      ipAddress: { ipAddressHeaders: ["x-forwarded-for"] },
    },
    plugins: [
      ...(options.scjwt === undefined
        ? []
        : [
            scjwt({
              tokenPlacement: options.scjwt.header === true ? "header" : "cookie",
              fingerprint: { mode: options.scjwt.mode },
            }),
          ]),
      twoFactor({ skipVerificationOnEnable: true }),
      admin(),
    ],
  })
  handler = auth.handler
  const api = `${url}${basePath}`

  const context = () => auth.$context

  return {
    url,
    api,
    auth,
    tables,
    /** Origins its origin check lets through, besides its own. */
    trusted,
    /** A person there; their address verified unless `verified` is false. */
    addPerson: async (email: string, password: string, verified = true) => {
      const created = await auth.api.signUpEmail({ body: { email, password, name: email } })
      if (verified) {
        await (await context()).internalAdapter.updateUser(created.user.id, { emailVerified: true })
      }
      return created.user.id
    },
    /** Turns two-factor on for a person; the authenticator's secret (base32). */
    enableTotp: async (email: string, password: string) => {
      const signedIn = await auth.api.signInEmail({ body: { email, password }, asResponse: true })
      const cookie = signedIn.headers
        .getSetCookie()
        .map((header) => header.split(";", 1)[0])
        .join("; ")
      const token = signedIn.headers.get("set-auth-token")
      const enabled = await auth.api.enableTwoFactor({
        body: { password },
        headers: new Headers(
          token === null ? { cookie, origin: url } : { authorization: `Bearer ${token}` },
        ),
      })
      return "totpURI" in enabled ? (new URL(enabled.totpURI).searchParams.get("secret") ?? "") : ""
    },
    /** As their admin bans someone: the person is marked and their sessions end. */
    ban: async (userId: string) => {
      const ctx = await context()
      await ctx.internalAdapter.updateUser(userId, { banned: true })
      await ctx.internalAdapter.deleteUserSessions(userId)
    },
    remove: async (userId: string) => {
      const ctx = await context()
      await ctx.internalAdapter.deleteUserSessions(userId)
      await ctx.internalAdapter.deleteUser(userId)
    },
    /** Something else answers every request until called with null. */
    answerInstead: (answer: ((request: Request) => Response) | null) => {
      instead = answer
    },
    sessionsOf: (userId: string) =>
      (tables.session ?? []).filter((row) => row.userId === userId).length,
    stop: () => server.stop(true),
  }
}

export type TheirServer = ReturnType<typeof startTheirServer>
