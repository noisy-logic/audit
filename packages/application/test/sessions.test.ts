/**
 * Core sessions: the row core wrote decides, checked against the epoch, the member, the idle and
 * maximum lifetime, the browser binding, the provider's revalidation and the second-factor policy.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { CLIENT_IP_HEADER, sessionCookieName } from "@audit/application/auth/cookies"
import { cleanupAuth } from "@audit/application/auth/cleanup"
import { AuthStore } from "@audit/application/auth/ports"
import { type AuthProvider, AuthProviders } from "@audit/application/auth/provider"
import { issueSession, Sessions, sessionsLayer } from "@audit/application/identity/sessions"
import { AuthUnavailable } from "@audit/domain/errors"
import { makeTestDatabase, type TestDatabase } from "@audit/testkit/database"
import { addPerson, type Person, setupWorkspace } from "@audit/testkit/fixtures"
import { Cause, Effect, Exit, Layer } from "effect"

const HOME = { ip: "203.0.113.10", ua: "Mozilla/5.0 Chrome/150" }

let database: TestDatabase
let owner: Person

/** A remote provider whose answer to "does this session still hold" the test sets. */
let remoteAnswer: "valid" | "revoked" | "down" = "valid"
const remote: AuthProvider = {
  id: "remote",
  label: "Remote",
  fields: [],
  configure: (settings) => Effect.succeed({ settings, issuer: "https://remote.example" }),
  describe: () => ({ methods: [], secondFactor: [] }),
  reportsMfa: false,
  revalidateEverySeconds: 600,
  revalidate: () =>
    remoteAnswer === "down"
      ? Effect.fail(new AuthUnavailable({ message: "down" }))
      : Effect.succeed(remoteAnswer),
}

const layer = (recoveryMode = false) =>
  sessionsLayer.pipe(
    Layer.provideMerge(
      Layer.effectDiscard(
        Effect.flatMap(Effect.service(AuthProviders), (registry) => registry.register(remote)),
      ).pipe(Layer.provideMerge(AuthProviders.layer({ recoveryMode }))),
    ),
  )

const headersOf = (cookie: string, device = HOME) =>
  new Headers({ cookie, [CLIENT_IP_HEADER]: device.ip, "user-agent": device.ua })

/** A session for `person` from `provider`, written as a sign-in would, and its cookie pair. */
const signIn = async (
  person: Person,
  options: { provider?: string; mfaAt?: Date | null; revalidate?: boolean } = {},
) => {
  const issued = await database.runtime.runPromise(
    Effect.gen(function* () {
      const state = yield* (yield* AuthStore).state()
      return yield* issueSession({
        userId: person.userId,
        scope: "full",
        provider: options.provider ?? state.provider,
        issuer: state.issuer,
        subject: person.userId,
        sessionRef: "ref-1",
        mfaAt: options.mfaAt ?? null,
        epoch: state.epoch,
        revalidateEverySeconds: options.revalidate === true ? 600 : undefined,
        headers: headersOf("", HOME),
      })
    }),
  )
  return { cookie: issued.cookie.split(";")[0]!, id: issued.session.id }
}

const resolve = (headers: Headers, mode: "refresh" | "recheck" = "refresh", recovery = false) =>
  database.runtime.runPromiseExit(
    Effect.gen(function* () {
      const sessions = yield* Sessions
      return mode === "refresh"
        ? yield* sessions.resolve(headers)
        : yield* sessions.resolveWithoutRefresh(headers)
    }).pipe(Effect.provide(layer(recovery))),
  )

const failure = (exit: Exit.Exit<unknown, unknown>) =>
  Exit.isFailure(exit) ? Cause.squash(exit.cause) : undefined

const sql = (strings: TemplateStringsArray, ...values: ReadonlyArray<unknown>) =>
  database.superuser(strings, ...values)

beforeAll(async () => {
  database = await makeTestDatabase()
  owner = await setupWorkspace(database)
  await sql`update workspace set settings = coalesce(settings, '{}'::jsonb) || '{"idleDays": 1}'::jsonb`
}, 60_000)

afterAll(() => database.drop())

describe("lifetime", () => {
  test("a background recheck does not extend an idle session, nor does a lookup revive it", async () => {
    const recent = await signIn(owner)
    expect(Exit.isSuccess(await resolve(headersOf(recent.cookie), "recheck"))).toBe(true)
    const { cookie, id } = await signIn(owner)
    await sql`update auth_sessions set last_seen_at = now() - interval '2 days' where id = ${id}`
    expect(failure(await resolve(headersOf(cookie), "recheck"))).toMatchObject({
      _tag: "Unauthorized",
      message: "The session expired after inactivity",
    })
    expect(failure(await resolve(headersOf(cookie)))).toMatchObject({ _tag: "Unauthorized" })
  })

  test("the maximum lifetime counts from the sign-in, however active the session", async () => {
    const { cookie, id } = await signIn(owner)
    await sql`update auth_sessions set created_at = now() - interval '31 days' where id = ${id}`
    expect(failure(await resolve(headersOf(cookie)))).toMatchObject({
      message: "The session expired",
    })
  })

  test("a raised epoch ends every session at once", async () => {
    const { cookie } = await signIn(owner)
    expect(Exit.isSuccess(await resolve(headersOf(cookie)))).toBe(true)
    await database.runtime.runPromise(
      Effect.flatMap(Effect.service(AuthStore), (s) => s.raiseEpoch()),
    )
    expect(failure(await resolve(headersOf(cookie)))).toMatchObject({
      message: "The session ended",
    })
  })

  test("a deactivated person's session ends at the next lookup", async () => {
    const person = await addPerson(database, owner, "Leaving Person", "member")
    const { cookie, id } = await signIn(person)
    await sql`update user_profiles set deactivated_at = now() where user_id = ${person.userId}`
    expect(failure(await resolve(headersOf(cookie), "recheck"))).toMatchObject({
      _tag: "Unauthorized",
    })
    const [row] = await sql`select revoked_at from auth_sessions where id = ${id}`
    expect(row.revoked_at).not.toBeNull()
  })
})

describe("the browser binding", () => {
  test("a new network or a new browser version keeps the session; both at once do not", async () => {
    const { cookie } = await signIn(owner)
    const onTrain = { ip: "198.51.100.77", ua: HOME.ua }
    expect(Exit.isSuccess(await resolve(headersOf(cookie, onTrain)))).toBe(true)
    // Re-bound to the train: the browser may update there.
    expect(Exit.isSuccess(await resolve(headersOf(cookie, { ...onTrain, ua: "Chrome/151" })))).toBe(
      true,
    )
    const thief = { ip: "192.0.2.50", ua: "curl/8.9.1" }
    expect(failure(await resolve(headersOf(cookie, thief)))).toMatchObject({
      message: "This session belongs to another browser",
    })
    expect(Exit.isSuccess(await resolve(headersOf(cookie, { ...onTrain, ua: "Chrome/151" })))).toBe(
      true,
    )
  })

  test("a background recheck never re-binds", async () => {
    const { cookie, id } = await signIn(owner)
    const [before] = await sql`select bound_ip from auth_sessions where id = ${id}`
    await resolve(headersOf(cookie, { ...HOME, ip: "198.51.100.1" }), "recheck")
    const [after] = await sql`select bound_ip from auth_sessions where id = ${id}`
    expect(after.bound_ip).toBe(before.bound_ip)
  })
})

describe("cookie shadowing", () => {
  test("another cookie of the same name, before or after, does not hide the session", async () => {
    const { cookie } = await signIn(owner)
    const name = sessionCookieName(database.config.url)
    const shadow = `${name}=planted-by-a-sibling-host`
    expect(Exit.isSuccess(await resolve(headersOf(`${shadow}; ${cookie}`)))).toBe(true)
    expect(Exit.isSuccess(await resolve(headersOf(`${cookie}; ${shadow}`)))).toBe(true)
    expect(failure(await resolve(headersOf(shadow)))).toMatchObject({ message: "Not signed in" })
  })

  test("only the core cookie signs in: the provider's own cookie is no session", async () => {
    await signIn(owner)
    const [row] = await sql`select token_hash from auth_sessions limit 1`
    expect(
      failure(await resolve(headersOf(`better-auth.session_token=${row.token_hash}`))),
    ).toMatchObject({
      message: "Not signed in",
    })
  })
})

describe("the second-factor policy", () => {
  test("it reads the sign-in's second factor, not an enrolment", async () => {
    await sql`update workspace set settings = settings || '{"twoFactorPolicy": "everyone"}'::jsonb`
    try {
      // Enrolled, but this sign-in had no second factor.
      await sql`update "user" set two_factor_enabled = true where id = ${owner.userId}`
      const without = await signIn(owner)
      const withFactor = await signIn(owner, { mfaAt: new Date() })
      const a = await resolve(headersOf(without.cookie))
      const b = await resolve(headersOf(withFactor.cookie))
      expect(Exit.isSuccess(a) && a.value.twoFactorRequired).toBe(true)
      expect(Exit.isSuccess(b) && b.value.twoFactorRequired).toBe(false)
    } finally {
      await sql`update "user" set two_factor_enabled = false where id = ${owner.userId}`
      await sql`update workspace set settings = settings || '{"twoFactorPolicy": "off"}'::jsonb`
    }
  })
})

describe("a provider that ends sessions on its own", () => {
  const remoteSession = async () => {
    await sql`update auth_state set provider = 'remote', issuer = 'https://remote.example'`
    return signIn(owner, { provider: "remote", revalidate: true })
  }

  test("past revalidate_after it is asked inline; down is a 503, never a sign-out", async () => {
    try {
      const { cookie, id } = await remoteSession()
      await sql`update auth_sessions set revalidate_after = now() - interval '1 minute' where id = ${id}`
      remoteAnswer = "down"
      const down = failure(await resolve(headersOf(cookie)))
      expect(down).toBeInstanceOf(AuthUnavailable)
      const [kept] = await sql`select revoked_at from auth_sessions where id = ${id}`
      expect(kept.revoked_at).toBeNull()
      // A socket recheck asks nobody: it closes, and the reconnect asks.
      expect(failure(await resolve(headersOf(cookie), "recheck"))).toMatchObject({
        _tag: "Unauthorized",
      })
      remoteAnswer = "valid"
      expect(Exit.isSuccess(await resolve(headersOf(cookie)))).toBe(true)
      const [moved] =
        await sql`select revalidate_after > now() as later from auth_sessions where id = ${id}`
      expect(moved.later).toBe(true)
      await sql`update auth_sessions set revalidate_after = now() - interval '1 minute' where id = ${id}`
      remoteAnswer = "revoked"
      expect(failure(await resolve(headersOf(cookie)))).toMatchObject({ _tag: "Unauthorized" })
      expect(failure(await resolve(headersOf(cookie)))).toMatchObject({
        message: "The session ended",
      })
      // Recorded, as the server's own act: the person did not sign out.
      const ended = await sql`select actor_type, entity_id, meta->'details' as details
        from trail_events where action = 'auth.session_ended'`
      expect(ended).toHaveLength(1)
      expect(ended[0]).toMatchObject({
        actor_type: "system",
        entity_id: owner.userId,
        details: { provider: "remote", reason: "ended_at_provider" },
      })
    } finally {
      remoteAnswer = "valid"
      await sql`update auth_state set provider = 'builtin', issuer = 'audit'`
    }
  })
})

describe("recovery mode", () => {
  test("ordinary sessions answer 503 and are kept for when it ends", async () => {
    const { cookie, id } = await signIn(owner)
    expect(failure(await resolve(headersOf(cookie), "refresh", true))).toBeInstanceOf(
      AuthUnavailable,
    )
    const [row] = await sql`select revoked_at from auth_sessions where id = ${id}`
    expect(row.revoked_at).toBeNull()
    expect(Exit.isSuccess(await resolve(headersOf(cookie)))).toBe(true)
  })
})

describe("the daily cleanup", () => {
  test("drops spent tokens and sessions that ended a week ago, nothing live", async () => {
    const person = await addPerson(database, owner, "Cleo Cleanup", "member")
    const live = await signIn(person)
    const ended = await signIn(person)
    const recent = await signIn(person)
    const sql = database.superuser
    await sql`update auth_sessions set revoked_at = now() - interval '8 days' where id = ${ended.id}`
    await sql`update auth_sessions set revoked_at = now() - interval '1 day' where id = ${recent.id}`
    await sql`insert into auth_tokens (kind, token_hash, auth_epoch, expires_at) values
      ('flow', 'spent', 1, now() - interval '1 minute'), ('flow', 'fresh', 1, now() + interval '5 minutes')`
    await database.runtime.runPromise(cleanupAuth)
    const left = await sql`select id from auth_sessions where user_id = ${person.userId}`
    expect(left.map((row: { id: string }) => row.id).toSorted()).toEqual(
      [live.id, recent.id].toSorted(),
    )
    const tokens =
      await sql`select token_hash from auth_tokens where token_hash in ('spent', 'fresh')`
    expect(tokens.map((row: { token_hash: string }) => row.token_hash)).toEqual(["fresh"])
  })
})
