/**
 * The bounds on resolving links for a person: at most 100 keys a request, and a rate per person,
 * so a page (or a script) cannot make the providers call outside services without end.
 */
import { describe, expect, test } from "bun:test"
import { resolveLinks, searchLinks } from "@audit/application/components/link-requests"
import { LinkDirectory, makeLinkDirectory } from "@audit/application/components/links"
import {
  NotificationStore,
  type NotificationStoreShape,
} from "@audit/application/notifications/ports"
import { ReferenceStore, type ReferenceStoreShape } from "@audit/application/references"
import type { RateLimiter } from "@audit/application/shared/rate-limiter"
import { CurrentActor } from "@audit/domain/actor"
import type { UserId } from "@audit/domain/ids"
import { rateLimiterLayer } from "@audit/infrastructure/rate-limit/in-memory"
import { Effect, Exit, Layer, ManagedRuntime } from "effect"

const alice = "00000000-0000-7000-8000-00000000000a" as UserId
const bob = "00000000-0000-7000-8000-00000000000b" as UserId

/** One rate limiter for all of a test's requests, as the server has. */
const run = <A, E>(
  userId: UserId,
  effect: Effect.Effect<
    A,
    E,
    LinkDirectory | CurrentActor | RateLimiter | ReferenceStore | NotificationStore
  >,
  runtime: ManagedRuntime.ManagedRuntime<
    LinkDirectory | RateLimiter | ReferenceStore | NotificationStore,
    never
  >,
) =>
  runtime.runPromiseExit(
    effect.pipe(Effect.provideService(CurrentActor, { _tag: "user", userId, role: "member" })),
  )

const world = () =>
  ManagedRuntime.make(
    Layer.mergeAll(
      Layer.succeed(LinkDirectory, makeLinkDirectory()),
      // Every key counts as written where the person reads: only the limits are under test.
      Layer.succeed(ReferenceStore, {
        readableKeys: (_viewer, keys) => Effect.succeed(keys),
      } as ReferenceStoreShape),
      // Readers without a language of their own: only the locale reads are used.
      Layer.succeed(NotificationStore, {
        findProfileLocale: () => Effect.succeed(undefined),
        findWorkspaceSettings: () => Effect.succeed(undefined),
      } as unknown as NotificationStoreShape),
      rateLimiterLayer({
        "links.resolve": { max: 3, windowMs: 60_000 },
        "links.search": { max: 1, windowMs: 60_000 },
      }),
    ),
  )

describe("link limits", () => {
  test("a person resolving too often is refused, others are not", async () => {
    const layer = world()
    for (let at = 0; at < 3; at++) {
      expect(Exit.isSuccess(await run(alice, resolveLinks(["git:issue:a"]), layer))).toBe(true)
    }
    const refused = await run(alice, resolveLinks(["git:issue:a"]), layer)
    expect(refused).toMatchObject({ _tag: "Failure" })
    expect(JSON.stringify(refused)).toContain("RateLimited")
    expect(Exit.isSuccess(await run(bob, resolveLinks(["git:issue:a"]), layer))).toBe(true)
  })

  test("more than 100 keys at once are refused before any provider is asked", async () => {
    const keys = Array.from({ length: 101 }, (_, at) => `git:issue:${at}`)
    const refused = await run(alice, resolveLinks(keys), world())
    expect(JSON.stringify(refused)).toContain("At most 100 keys at once")
  })

  test("the picker has its own, smaller allowance", async () => {
    const layer = world()
    const search = searchLinks({ componentId: "git", linkId: "issue", query: "x" })
    expect(Exit.isSuccess(await run(alice, search, layer))).toBe(true)
    expect(JSON.stringify(await run(alice, search, layer))).toContain("RateLimited")
  })
})
