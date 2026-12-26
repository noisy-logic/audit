/**
 * Links to things outside Audit, as the host keeps them. Running components register link
 * providers here; core asks it which written addresses are outside things (`match`) and what one
 * viewer may know of a batch of keys (`resolve`).
 *
 * Two caches, kept apart: a key's content (its card, and the resource it belongs to, such as a
 * repository) is the same for everyone, and whether a viewer may see a resource is per viewer.
 * A viewer gets a card only through their own visibility entry or their own provider call; calls
 * in flight are shared only by the same viewer, so two people resolving one key at once never see
 * each other's answer. A provider that fails, passes its time limit or answers nothing makes the
 * key hidden and caches nothing; an entry past its age is never served. Invalidations reach
 * every instance (`InstanceSignals`), and an answer started before one is returned but not kept.
 */
import type { ComponentId } from "@audit/domain/components/manifest"
import {
  externalKey,
  HIDDEN_LINK,
  isLocalLinkKey,
  LINK_LIMITS,
  type LinkCard,
  type LinkView,
  parseExternalKey,
} from "@audit/domain/components/links"
import { ValidationError } from "@audit/domain/errors"
import type { UserId } from "@audit/domain/ids"
import { Context, Deferred, Effect, Layer, Redacted } from "effect"
import { currentUser } from "../current-user.ts"
import type { ExternalTarget } from "../references.ts"
import { RateLimiter } from "../shared/rate-limiter.ts"
import { Secrets } from "../shared/secrets.ts"
import { InstanceSignals } from "../shared/signals.ts"
import { publishComponentRealtime } from "./host.ts"

/** What a provider said of one key for one viewer, already checked by the runtime. */
export type LinkAnswer =
  | {
      readonly state: "visible"
      readonly card: LinkCard
      /** What visibility is decided on, such as the repository; the key itself by default. */
      readonly resource: string
      /** How long the card and this viewer's visibility may be reused; 0 keeps neither. */
      readonly maxAgeMs: number
    }
  | { readonly state: "hidden"; readonly resource: string | null; readonly maxAgeMs: number }
  | { readonly state: "connect"; readonly label: string; readonly path: string }

export interface LinkSearchResult {
  readonly url: string
  readonly key: string
  readonly card: LinkCard
}

/** A running component's link provider, wrapped by the runtime: time limited, never failing. */
export interface LinkProviderEntry {
  readonly componentId: ComponentId
  readonly linkId: string
  /** `URLPattern`s of the addresses it recognises. */
  readonly patterns: ReadonlyArray<URLPattern>
  /** Its own key for an address, or `null`. */
  readonly parse: (url: URL) => string | null
  /** Answers by its own key; a key missing from the map is hidden and not cached. */
  readonly resolve: (
    locals: ReadonlyArray<string>,
    userId: UserId,
  ) => Effect.Effect<ReadonlyMap<string, LinkAnswer>>
  readonly search?: (
    userId: UserId,
    query: string,
    limit: number,
  ) => Effect.Effect<ReadonlyArray<{ readonly url: string; readonly card: LinkCard }>>
}

/** What an invalidation drops: keys' content, or what one viewer (or everyone) may see. */
export type LinkChange =
  | { readonly keys: ReadonlyArray<string> }
  | { readonly viewer: UserId | "*"; readonly keys?: ReadonlyArray<string> }

export interface LinkDirectoryShape {
  /** Adds a provider until the returned effect runs. */
  readonly register: (entry: LinkProviderEntry) => Effect.Effect<Effect.Effect<void>>
  /** The key of the first running provider that recognises `address`, or `null`. */
  readonly match: (address: string) => ExternalTarget | null
  /** Whether `componentId` has a provider running here: only its keys are kept in step. */
  readonly running: (componentId: string) => boolean
  /** Providers running here. */
  readonly providers: () => ReadonlyArray<{
    readonly componentId: ComponentId
    readonly linkId: string
  }>
  /** What `userId` may know of each key. Unknown and malformed keys are hidden. */
  readonly resolve: (
    userId: UserId,
    keys: ReadonlyArray<string>,
  ) => Effect.Effect<ReadonlyMap<string, LinkView>>
  /** The picker: one provider's matches for `query`, as `userId` may see them. */
  readonly search: (
    userId: UserId,
    componentId: string,
    linkId: string,
    query: string,
    limit: number,
  ) => Effect.Effect<ReadonlyArray<LinkSearchResult>>
  /** Drops cached answers on this instance; `invalidateLinks` reaches all of them. */
  readonly forget: (change: LinkChange) => Effect.Effect<void>
}

export class LinkDirectory extends Context.Service<LinkDirectory, LinkDirectoryShape>()(
  "@audit/application/LinkDirectory",
) {}

/** Keys per provider call; a bigger batch is split. */
const PROVIDER_BATCH = 50
/** Cache sizes; past them the oldest entries go first. */
const MAX_CONTENT = 20_000
const MAX_VIEWERS = 5_000

interface Content {
  readonly card: LinkCard
  readonly resource: string
  readonly expiresAt: number
}

interface Visibility {
  readonly visible: boolean
  readonly expiresAt: number
}

/** The visibility entry of a key whose hidden answer named no resource. */
const keyResource = (key: string) => `\u0000${key}`

const capped = <K, V>(map: Map<K, V>, max: number) => {
  while (map.size > max) map.delete(map.keys().next().value as K)
}

const viewOf = (answer: LinkAnswer | undefined): LinkView => {
  if (answer === undefined || answer.state === "hidden") return HIDDEN_LINK
  if (answer.state === "visible") return { state: "visible", card: answer.card }
  return { state: "connect", label: answer.label, path: answer.path }
}

export const makeLinkDirectory = (now: () => number = Date.now): LinkDirectoryShape => {
  const entries = new Map<string, LinkProviderEntry>()
  const content = new Map<string, Content>()
  const visibility = new Map<UserId, Map<string, Visibility>>()
  /** Calls in flight, per viewer and key: never shared between viewers. */
  const inFlight = new Map<string, Deferred.Deferred<LinkView>>()
  /** Raised by every invalidation: an answer started before it is not cached. */
  let generation = 0

  const liveContent = (key: string) => {
    const entry = content.get(key)
    if (entry === undefined) return undefined
    if (entry.expiresAt > now()) return entry
    content.delete(key)
    return undefined
  }

  const liveVisibility = (userId: UserId, resource: string) => {
    const entry = visibility.get(userId)?.get(resource)
    if (entry === undefined) return undefined
    if (entry.expiresAt > now()) return entry
    visibility.get(userId)?.delete(resource)
    return undefined
  }

  const cached = (userId: UserId, key: string): LinkView | undefined => {
    const known = liveContent(key)
    if (known !== undefined) {
      const seen = liveVisibility(userId, known.resource)
      if (seen !== undefined)
        return seen.visible ? { state: "visible", card: known.card } : HIDDEN_LINK
    }
    return liveVisibility(userId, keyResource(key))?.visible === false ? HIDDEN_LINK : undefined
  }

  const remember = (userId: UserId, key: string, answer: LinkAnswer) => {
    if (answer.state === "connect" || answer.maxAgeMs <= 0) return
    const expiresAt = now() + answer.maxAgeMs
    let seen = visibility.get(userId)
    if (seen === undefined) {
      seen = new Map()
      visibility.set(userId, seen)
      capped(visibility, MAX_VIEWERS)
    }
    if (answer.state === "visible") {
      content.delete(key)
      content.set(key, { card: answer.card, resource: answer.resource, expiresAt })
      capped(content, MAX_CONTENT)
      seen.set(answer.resource, { visible: true, expiresAt })
      return
    }
    seen.set(keyResource(key), { visible: false, expiresAt })
    if (answer.resource !== null) seen.set(answer.resource, { visible: false, expiresAt })
  }

  /** One provider call for `keys` of `entry`, as `userId`; settles their calls in flight. */
  const ask = (
    entry: LinkProviderEntry,
    userId: UserId,
    keys: ReadonlyArray<{ readonly key: string; readonly local: string }>,
    waiting: ReadonlyMap<string, Deferred.Deferred<LinkView>>,
  ) =>
    Effect.gen(function* () {
      const started = generation
      const answers = yield* entry.resolve(
        keys.map((item) => item.local),
        userId,
      )
      const keep = started === generation
      for (const { key, local } of keys) {
        const answer = answers.get(local)
        if (keep && answer !== undefined) remember(userId, key, answer)
        yield* Deferred.succeed(waiting.get(key)!, viewOf(answer))
      }
    }).pipe(
      Effect.ensuring(
        Effect.gen(function* () {
          // Whatever happened, nobody waits forever and the next request asks again.
          for (const { key } of keys) {
            const deferred = waiting.get(key)!
            yield* Deferred.succeed(deferred, HIDDEN_LINK)
            if (inFlight.get(`${userId}\u0000${key}`) === deferred)
              inFlight.delete(`${userId}\u0000${key}`)
          }
        }),
      ),
    )

  const forgetKeys = (keys: ReadonlyArray<string>) => {
    for (const key of keys) {
      content.delete(key)
      for (const seen of visibility.values()) seen.delete(keyResource(key))
    }
  }

  const forgetViewer = (viewer: UserId | "*", keys: ReadonlyArray<string> | undefined) => {
    const viewers =
      viewer === "*" ? [...visibility.values()] : [visibility.get(viewer) ?? new Map()]
    if (keys === undefined) {
      for (const seen of viewers) seen.clear()
      return
    }
    const resources = keys.flatMap((key) => {
      const known = content.get(key)
      return known === undefined ? [keyResource(key)] : [keyResource(key), known.resource]
    })
    for (const seen of viewers) for (const resource of resources) seen.delete(resource)
  }

  return {
    register: (entry) =>
      Effect.sync(() => {
        const id = `${entry.componentId}:${entry.linkId}`
        if (entries.has(id)) throw new Error(`link provider ${id} is already registered`)
        entries.set(id, entry)
        return Effect.sync(() => {
          if (entries.get(id) !== entry) return
          entries.delete(id)
          // Its keys resolve no more; drop what was cached so a later start asks afresh.
          const prefix = `${id}:`
          for (const key of content.keys()) if (key.startsWith(prefix)) content.delete(key)
          generation++
        })
      }),
    match: (address) => {
      let url: URL
      try {
        url = new URL(address)
      } catch {
        return null
      }
      if (url.protocol !== "https:" && url.protocol !== "http:") return null
      for (const entry of entries.values()) {
        if (!entry.patterns.some((pattern) => pattern.test(url))) continue
        const local = entry.parse(url)
        if (local !== null && isLocalLinkKey(local)) {
          return { key: externalKey(entry.componentId, entry.linkId, local), url: address }
        }
      }
      return null
    },
    running: (componentId) =>
      [...entries.values()].some((entry) => entry.componentId === componentId),
    providers: () =>
      [...entries.values()].map((entry) => ({
        componentId: entry.componentId,
        linkId: entry.linkId,
      })),
    resolve: (userId, keys) =>
      Effect.gen(function* () {
        const views = new Map<string, LinkView>()
        const waiting = new Map<string, Deferred.Deferred<LinkView>>()
        const batches = new Map<
          LinkProviderEntry,
          Array<{ readonly key: string; readonly local: string }>
        >()
        for (const key of new Set(keys)) {
          const parts = parseExternalKey(key)
          const entry =
            parts === null ? undefined : entries.get(`${parts.componentId}:${parts.linkId}`)
          if (parts === null || entry === undefined) {
            views.set(key, HIDDEN_LINK)
            continue
          }
          const known = cached(userId, key)
          if (known !== undefined) {
            views.set(key, known)
            continue
          }
          const flightKey = `${userId}\u0000${key}`
          const flying = inFlight.get(flightKey)
          if (flying !== undefined) {
            waiting.set(key, flying)
            continue
          }
          const deferred = yield* Deferred.make<LinkView>()
          inFlight.set(flightKey, deferred)
          waiting.set(key, deferred)
          const batch = batches.get(entry) ?? []
          batch.push({ key, local: parts.local })
          batches.set(entry, batch)
        }
        const calls = [...batches].flatMap(([entry, items]) => {
          const chunks: Array<Effect.Effect<void>> = []
          for (let at = 0; at < items.length; at += PROVIDER_BATCH) {
            chunks.push(ask(entry, userId, items.slice(at, at + PROVIDER_BATCH), waiting))
          }
          return chunks
        })
        yield* Effect.forEach(calls, (call) => call, { concurrency: "unbounded", discard: true })
        for (const [key, deferred] of waiting) views.set(key, yield* Deferred.await(deferred))
        return views
      }),
    search: (userId, componentId, linkId, query, limit) =>
      Effect.gen(function* () {
        const entry = entries.get(`${componentId}:${linkId}`)
        if (entry?.search === undefined) return []
        const found = yield* entry.search(userId, query, limit)
        return found.slice(0, limit).flatMap((item) => {
          let url: URL
          try {
            url = new URL(item.url)
          } catch {
            return []
          }
          const local = entry.patterns.some((pattern) => pattern.test(url))
            ? entry.parse(url)
            : null
          return local === null || !isLocalLinkKey(local)
            ? []
            : [{ url: item.url, key: externalKey(componentId, linkId, local), card: item.card }]
        })
      }),
    forget: (change) =>
      Effect.sync(() => {
        generation++
        if ("viewer" in change) forgetViewer(change.viewer, change.keys)
        else forgetKeys(change.keys)
      }),
  }
}

const SIGNAL = "links"

/**
 * The directory, with every instance's invalidations applied to it. The subscription lasts as
 * long as the layer.
 */
export const linkDirectoryLayer = Layer.effect(
  LinkDirectory,
  Effect.gen(function* () {
    const directory = makeLinkDirectory()
    const signals = yield* InstanceSignals
    yield* signals.subscribe(SIGNAL, (data) => directory.forget(data as LinkChange))
    return directory
  }),
)

/** Drops `change` on every instance; the open tabs that show the keys are told by the caller. */
const invalidateLinks = (change: LinkChange) =>
  Effect.gen(function* () {
    // At once here, so the caller's next read is fresh even before the signal comes back.
    yield* (yield* LinkDirectory).forget(change)
    const signals = yield* InstanceSignals
    if (change.keys === undefined) return yield* signals.publish(SIGNAL, change)
    // A notice carries a few kilobytes: a dozen keys at their longest.
    for (let at = 0; at < change.keys.length; at += 12) {
      yield* signals.publish(SIGNAL, { ...change, keys: change.keys.slice(at, at + 12) })
    }
  })

/** The realtime topic open tabs reload cards on; its data is `{ keys }`, nothing else. */
export const LINKS_TOPIC = "links.changed"

/**
 * A component's invalidation of its provider `linkId`'s keys (`keys`), or of what one viewer (or
 * everyone) may see (`viewer`). Every instance drops its cached answers, and the open tabs that
 * may show the keys are told which keys to ask for again: everyone's for content, the viewer's
 * for their visibility.
 */
export const invalidateComponentLinks = (
  componentId: ComponentId,
  linkId: string,
  change:
    | { readonly keys: ReadonlyArray<string> }
    | {
        readonly viewer: string
        readonly keys?: ReadonlyArray<string>
      },
) =>
  Effect.gen(function* () {
    const locals = change.keys ?? []
    if (locals.some((local) => !isLocalLinkKey(local))) {
      return yield* new ValidationError({ message: "A link key is 1 to 300 printable characters" })
    }
    const keys = locals.map((local) => externalKey(componentId, linkId, local))
    const viewer = "viewer" in change ? change.viewer : null
    if (viewer !== null && viewer !== "*" && !/^[0-9a-f-]{36}$/i.test(viewer)) {
      return yield* new ValidationError({ message: "userId is not a member id" })
    }
    yield* invalidateLinks(
      viewer === null
        ? { keys }
        : { viewer: viewer as UserId | "*", ...(change.keys === undefined ? {} : { keys }) },
    )
    const target =
      viewer === null || viewer === "*"
        ? ({ to: "workspace" } as const)
        : ({ to: "user", userId: viewer } as const)
    // Small pushes: realtime data stays under 8 KB.
    for (let at = 0; at === 0 || at < keys.length; at += 15) {
      yield* publishComponentRealtime(componentId, target, LINKS_TOPIC, {
        keys: keys.slice(at, at + 15),
      })
    }
  })

const IMAGE_PURPOSE = "links:image"

/**
 * A card whose avatars load through the server's proxy: each address is sealed into the proxy's
 * path, so the proxy fetches only what a provider put on a card, never an address a browser
 * chose, and the browser never contacts the outside host.
 */
export const proxiedCard = (card: LinkCard) =>
  Effect.gen(function* () {
    if (card.people === undefined) return card
    const secrets = yield* Secrets
    const people = yield* Effect.forEach(card.people, (person) =>
      person.avatarUrl === undefined
        ? Effect.succeed(person)
        : Effect.map(secrets.seal(IMAGE_PURPOSE, person.avatarUrl), (sealed) => ({
            ...person,
            avatarUrl: `/api/links/image/${Buffer.from(sealed.nonce, "base64").toString("base64url")}.${Buffer.from(sealed.ciphertext, "base64").toString("base64url")}`,
          })),
    )
    return { ...card, people }
  })

/** The address a proxy token seals, or `null` for a token the server did not make. */
export const openImageToken = (token: string) =>
  Effect.gen(function* () {
    const match = /^([A-Za-z0-9_-]{16})\.([A-Za-z0-9_-]{20,4000})$/.exec(token)
    if (match === null) return null
    const secrets = yield* Secrets
    const opened = yield* Effect.exit(
      secrets.open(IMAGE_PURPOSE, {
        nonce: Buffer.from(match[1]!, "base64url").toString("base64"),
        ciphertext: Buffer.from(match[2]!, "base64url").toString("base64"),
      }),
    )
    return opened._tag === "Success" ? Redacted.value(opened.value) : null
  })

/** Rate limits per signed-in person: card batches and picker searches. */
export const LINK_RATE_BUCKETS = {
  "links.resolve": { max: 600, windowMs: 60_000 },
  "links.search": { max: 120, windowMs: 60_000 },
  "links.image": { max: 600, windowMs: 60_000 },
} as const

/** What the signed-in person may know of up to 100 keys, for the cards of one screen. */
export const resolveLinks = (keys: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const userId = yield* currentUser("links.resolve")
    if (keys.length > LINK_LIMITS.keysPerRequest) {
      return yield* new ValidationError({
        field: "keys",
        message: `At most ${LINK_LIMITS.keysPerRequest} keys at once`,
      })
    }
    yield* (yield* RateLimiter).check("links.resolve", userId)
    const views = yield* (yield* LinkDirectory).resolve(userId, keys)
    return Object.fromEntries(views)
  })

/** The picker: one provider's matches for the signed-in person. */
export const searchLinks = (input: {
  readonly componentId: string
  readonly linkId: string
  readonly query: string
  readonly limit?: number
}) =>
  Effect.gen(function* () {
    const userId = yield* currentUser("links.search")
    if (input.query.length > LINK_LIMITS.queryLength) {
      return yield* new ValidationError({ field: "query", message: "The search is too long" })
    }
    yield* (yield* RateLimiter).check("links.search", userId)
    const limit = Math.min(Math.max(1, input.limit ?? 10), LINK_LIMITS.searchResults)
    return yield* (yield* LinkDirectory).search(
      userId,
      input.componentId,
      input.linkId,
      input.query,
      limit,
    )
  })

/** An image a card shows, as fetched for the proxy. */
export interface LinkImage {
  readonly type: string
  readonly bytes: Uint8Array
}

export interface LinkImagesShape {
  /**
   * Fetches `url` (`https:`, a public address, no redirects) if it is an image of an allowed
   * type within the size limit; `null` otherwise or when it fails.
   */
  readonly fetch: (url: string) => Effect.Effect<LinkImage | null>
}

export class LinkImages extends Context.Service<LinkImages, LinkImagesShape>()(
  "@audit/application/LinkImages",
) {}

/** A card's image for the signed-in person, from a token only the server makes. */
export const linkImage = (token: string) =>
  Effect.gen(function* () {
    const userId = yield* currentUser("links.image")
    yield* (yield* RateLimiter).check("links.image", userId)
    const url = yield* openImageToken(token)
    return url === null ? null : yield* (yield* LinkImages).fetch(url)
  })
