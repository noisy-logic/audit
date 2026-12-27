/**
 * The host's link caches: two viewers with different rights resolving the same keys at the same
 * time, in random interleavings, never get each other's answer; content is shared per key and
 * visibility kept per viewer and resource; expiry and invalidation ask the provider again, and an
 * answer that started before an invalidation is not kept.
 */
import { describe, expect, test } from "bun:test"
import {
  LINK_PROVIDER_BUDGET,
  type LinkAnswer,
  LinkDirectory,
  linkDirectoryLayer,
  type LinkProviderEntry,
  makeLinkDirectory,
} from "@audit/application/components/links"
import type { LinkCard, LinkView } from "@audit/domain/components/links"
import type { ComponentId } from "@audit/domain/components/manifest"
import type { UserId } from "@audit/domain/ids"
import { EventBus } from "@audit/application/shared/event-bus"
import { InstanceSignals, SIGNALS_RECONNECTED } from "@audit/application/shared/signals"
import { Effect, Layer, Stream } from "effect"

const alice = "00000000-0000-7000-8000-00000000000a" as UserId
const bob = "00000000-0000-7000-8000-00000000000b" as UserId
const carol = "00000000-0000-7000-8000-00000000000c" as UserId

const card = (local: string): LinkCard => ({
  kind: "issue",
  title: `Private title ${local}`,
  url: `https://git.example/${local}`,
})

/** A seeded generator, so a failing interleaving can be run again. */
const random = (seed: number) => () => {
  seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31
  return seed / 2 ** 31
}

interface Fake {
  readonly entry: LinkProviderEntry
  readonly calls: Array<{ readonly userId: UserId; readonly locals: ReadonlyArray<string> }>
  /** Who may see which repository (the part of the key before `#`). */
  readonly rights: Map<UserId, Set<string>>
  fail: boolean
}

const fakeProvider = (next: () => number, maxAgeMs = 60_000): Fake => {
  const fake: Fake = {
    calls: [],
    rights: new Map([
      [alice, new Set(["repo-1", "repo-2"])],
      [bob, new Set(["repo-2"])],
    ]),
    fail: false,
    entry: {
      componentId: "git" as ComponentId,
      linkId: "issue",
      patterns: [new URLPattern("https://git.example/*")],
      parse: (url) => url.pathname.slice(1),
      resolve: (locals, userId) =>
        Effect.gen(function* () {
          fake.calls.push({ userId, locals })
          // Answers arrive in any order: the interleaving under test.
          yield* Effect.sleep(`${Math.floor(next() * 15)} millis`)
          const answers = new Map<string, LinkAnswer>()
          if (fake.fail) return answers
          for (const local of locals) {
            const repo = local.split("#")[0]!
            const seen = fake.rights.get(userId)
            if (seen === undefined) {
              answers.set(local, { state: "connect", label: "Connect", path: "/x/git/connect" })
            } else if (seen.has(repo)) {
              answers.set(local, {
                state: "visible",
                card: card(local),
                resource: `git:issue:${repo}`,
                maxAgeMs,
              })
            } else {
              answers.set(local, { state: "hidden", resource: `git:issue:${repo}`, maxAgeMs })
            }
          }
          return answers
        }),
    },
  }
  return fake
}

const EN = { locale: "en" }

const KEYS = ["repo-1#1", "repo-1#2", "repo-2#7", "repo-3#9"].map((local) => `git:issue:${local}`)

/** What `userId` must see of `key` given fixed rights. */
const expected = (fake: Fake, userId: UserId, key: string): LinkView["state"] => {
  const seen = fake.rights.get(userId)
  if (seen === undefined) return "connect"
  return seen.has(key.split(":")[2]!.split("#")[0]!) ? "visible" : "hidden"
}

describe("link directory", () => {
  for (const seed of [1, 7, 42, 1_234, 99_991]) {
    test(`viewers never see each other's answer (interleaving ${seed})`, async () => {
      const next = random(seed)
      const fake = fakeProvider(next)
      const directory = makeLinkDirectory()
      await Effect.runPromise(Effect.asVoid(directory.register(fake.entry)))
      const viewers = [alice, bob, carol]
      const runs = Array.from({ length: 60 }, () => {
        const userId = viewers[Math.floor(next() * viewers.length)]!
        const keys = KEYS.filter(() => next() < 0.7)
        const invalidate = next() < 0.15
        return Effect.gen(function* () {
          yield* Effect.sleep(`${Math.floor(next() * 10)} millis`)
          if (invalidate) {
            yield* directory.forget(
              next() < 0.5 ? { keys: [KEYS[0]!] } : { viewer: viewers[Math.floor(next() * 3)]! },
            )
          }
          const views = yield* directory.resolve(userId, keys, EN)
          return { userId, keys, views }
        })
      })
      const results = await Effect.runPromise(Effect.all(runs, { concurrency: "unbounded" }))
      for (const { userId, keys, views } of results) {
        for (const key of keys) {
          const view = views.get(key)!
          expect({ userId, key, state: view.state }).toEqual({
            userId,
            key,
            state: expected(fake, userId, key),
          })
          if (view.state === "visible") expect(view.card.title).toBe(card(key.split(":")[2]!).title)
        }
      }
      // Same viewer and key at once share one call; different viewers never do.
      for (const call of fake.calls) expect(new Set(call.locals).size).toBe(call.locals.length)
    })
  }

  test("content is shared per key and visibility kept per viewer and resource", async () => {
    const fake = fakeProvider(() => 0)
    const directory = makeLinkDirectory()
    await Effect.runPromise(Effect.asVoid(directory.register(fake.entry)))
    await Effect.runPromise(directory.resolve(alice, ["git:issue:repo-2#7"], EN))
    // Bob has no visibility answer of his own: the provider is asked for him.
    const asBob = await Effect.runPromise(directory.resolve(bob, ["git:issue:repo-2#7"], EN))
    expect(asBob.get("git:issue:repo-2#7")?.state).toBe("visible")
    expect(fake.calls.map((call) => call.userId)).toEqual([alice, bob])
    // Both now known: nobody is asked again, and Bob's hidden repository stays hidden for him.
    await Effect.runPromise(directory.resolve(bob, ["git:issue:repo-1#1"], EN))
    const again = await Effect.runPromise(
      directory.resolve(bob, ["git:issue:repo-2#7", "git:issue:repo-1#1"], EN),
    )
    expect(again.get("git:issue:repo-1#1")).toEqual({ state: "hidden" })
    expect(fake.calls).toHaveLength(3)
  })

  test("expired answers are asked again, and a failing provider then means hidden", async () => {
    let now = 0
    const fake = fakeProvider(() => 0, 1_000)
    const directory = makeLinkDirectory(() => now)
    await Effect.runPromise(Effect.asVoid(directory.register(fake.entry)))
    const key = "git:issue:repo-1#1"
    expect((await Effect.runPromise(directory.resolve(alice, [key], EN))).get(key)?.state).toBe(
      "visible",
    )
    now = 1_001
    fake.fail = true
    expect((await Effect.runPromise(directory.resolve(alice, [key], EN))).get(key)).toEqual({
      state: "hidden",
    })
    expect(fake.calls).toHaveLength(2)
  })

  test("a viewer whose access was removed sees hidden once their answers are invalidated", async () => {
    const fake = fakeProvider(() => 0)
    const directory = makeLinkDirectory()
    await Effect.runPromise(Effect.asVoid(directory.register(fake.entry)))
    const key = "git:issue:repo-2#7"
    await Effect.runPromise(directory.resolve(bob, [key], EN))
    fake.rights.set(bob, new Set())
    // Cached: still the old answer until the provider says it changed.
    expect((await Effect.runPromise(directory.resolve(bob, [key], EN))).get(key)?.state).toBe(
      "visible",
    )
    await Effect.runPromise(directory.forget({ viewer: bob }))
    expect((await Effect.runPromise(directory.resolve(bob, [key], EN))).get(key)?.state).toBe(
      "hidden",
    )
    // Alice's answer was not touched.
    expect((await Effect.runPromise(directory.resolve(alice, [key], EN))).get(key)?.state).toBe(
      "visible",
    )
  })

  test("after a lost connection between instances, access is asked for again", async () => {
    const fake = fakeProvider(random(3))
    const handlers = new Map<string, (data: unknown, origin: "self") => Effect.Effect<void>>()
    const signals = Layer.succeed(
      InstanceSignals,
      InstanceSignals.of({
        publish: () => Effect.void,
        subscribe: (topic, handler) => Effect.sync(() => void handlers.set(topic, handler)),
      }),
    )
    const silentBus = Layer.succeed(
      EventBus,
      EventBus.of({ publish: () => Effect.void, subscribe: Effect.succeed(Stream.empty) }),
    )
    await Effect.runPromise(
      Effect.gen(function* () {
        const directory = yield* LinkDirectory
        yield* Effect.asVoid(directory.register(fake.entry))
        const key = "git:issue:repo-1#1"
        const seen = () =>
          Effect.map(directory.resolve(alice, [key], { locale: "en" }), (views) => views.get(key))
        expect((yield* seen())?.state).toBe("visible")
        // Another instance's notice that she lost the repository never arrived.
        fake.rights.set(alice, new Set())
        yield* handlers.get(SIGNALS_RECONNECTED)!(null, "self")
        expect((yield* seen())?.state).toBe("hidden")
      }).pipe(Effect.provide(linkDirectoryLayer.pipe(Layer.provide([signals, silentBus])))),
    )
  })

  test("an answer started before an invalidation is returned but not kept", async () => {
    const fake = fakeProvider(() => 0.9)
    const directory = makeLinkDirectory()
    await Effect.runPromise(Effect.asVoid(directory.register(fake.entry)))
    const key = "git:issue:repo-1#1"
    await Effect.runPromise(
      Effect.all(
        [
          directory.resolve(alice, [key], EN),
          Effect.andThen(Effect.sleep("2 millis"), directory.forget({ keys: [key] })),
        ],
        { concurrency: "unbounded" },
      ),
    )
    await Effect.runPromise(directory.resolve(alice, [key], EN))
    expect(fake.calls).toHaveLength(2)
  })

  test("a person's tabs spend their own budget with a provider, not everyone's", async () => {
    let now = 0
    const fake = fakeProvider(() => 0)
    const directory = makeLinkDirectory(() => now)
    await Effect.runPromise(Effect.asVoid(directory.register(fake.entry)))
    // Keys of a repository nobody may see are never cached as content: each one needs the
    // provider, as invented issue numbers would.
    fake.rights.set(alice, new Set())
    const asked = () => fake.calls.reduce((sum, call) => sum + call.locals.length, 0)
    for (let at = 0; at < LINK_PROVIDER_BUDGET.keys + 100; at += 100) {
      const invented = Array.from({ length: 100 }, (_, n) => `git:issue:repo-9#${at + n}`)
      await Effect.runPromise(directory.resolve(alice, invented, { locale: "en", fromTab: true }))
    }
    expect(asked()).toBe(LINK_PROVIDER_BUDGET.keys)
    // Past it her keys are hidden without asking; Bob's answers are untouched.
    const views = await Effect.runPromise(
      directory.resolve(alice, ["git:issue:repo-1#1"], { locale: "en", fromTab: true }),
    )
    expect(views.get("git:issue:repo-1#1")).toEqual({ state: "hidden" })
    expect(asked()).toBe(LINK_PROVIDER_BUDGET.keys)
    const asBob = await Effect.runPromise(
      directory.resolve(bob, ["git:issue:repo-2#7"], { locale: "en", fromTab: true }),
    )
    expect(asBob.get("git:issue:repo-2#7")?.state).toBe("visible")
    // Core's own reads (a notification's title) spend nothing, and the window moves on.
    fake.rights.set(alice, new Set(["repo-1"]))
    expect(
      (await Effect.runPromise(directory.resolve(alice, ["git:issue:repo-1#1"], EN))).get(
        "git:issue:repo-1#1",
      )?.state,
    ).toBe("visible")
    now = LINK_PROVIDER_BUDGET.windowMs
    expect(
      (
        await Effect.runPromise(
          directory.resolve(alice, ["git:issue:repo-1#2"], { locale: "en", fromTab: true }),
        )
      ).get("git:issue:repo-1#2")?.state,
    ).toBe("visible")
  })

  test("a key the provider gave no lasting answer for is remembered briefly", async () => {
    let now = 0
    const fake = fakeProvider(() => 0)
    const directory = makeLinkDirectory(() => now)
    await Effect.runPromise(Effect.asVoid(directory.register(fake.entry)))
    fake.fail = true
    const key = "git:issue:repo-1#404"
    for (let at = 0; at < 5; at++) await Effect.runPromise(directory.resolve(alice, [key], EN))
    expect(fake.calls).toHaveLength(1)
    // An invalidation, or a minute, asks again.
    fake.fail = false
    await Effect.runPromise(directory.forget({ keys: [key] }))
    expect((await Effect.runPromise(directory.resolve(alice, [key], EN))).get(key)?.state).toBe(
      "visible",
    )
    fake.fail = true
    await Effect.runPromise(directory.resolve(alice, ["git:issue:repo-1#405"], EN))
    now = 60_000
    await Effect.runPromise(directory.resolve(alice, ["git:issue:repo-1#405"], EN))
    expect(fake.calls).toHaveLength(4)
  })

  test("addresses match by pattern; unknown and malformed keys are hidden", async () => {
    const fake = fakeProvider(() => 0)
    const directory = makeLinkDirectory()
    const remove = await Effect.runPromise(directory.register(fake.entry))
    expect(directory.match("https://git.example/repo-1")).toEqual({
      key: "git:issue:repo-1",
      url: "https://git.example/repo-1",
    })
    expect(directory.match("https://other.example/repo-1")).toBeNull()
    const views = await Effect.runPromise(
      directory.resolve(alice, ["nope", "other:issue:x", "git:issue:repo-1#1"], EN),
    )
    expect(views.get("nope")).toEqual({ state: "hidden" })
    expect(views.get("other:issue:x")).toEqual({ state: "hidden" })
    await Effect.runPromise(remove)
    expect(directory.running("git")).toBe(false)
    expect(
      (await Effect.runPromise(directory.resolve(alice, ["git:issue:repo-1#1"], EN))).get(
        "git:issue:repo-1#1",
      ),
    ).toEqual({ state: "hidden" })
  })
})
