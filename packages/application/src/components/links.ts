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
 * key hidden and caches nothing but a short miss; an entry past its age is never served.
 * Invalidations reach every instance (`InstanceSignals`), and an answer started before one is
 * returned but not kept.
 *
 * What a person's tab asks for spends their own budget of provider answers, per provider, so one
 * person cannot spend a provider's allowance with the outside service for everyone.
 */
import type { ComponentId } from "@audit/domain/components/manifest"
import {
  externalKey,
  HIDDEN_LINK,
  isLocalLinkKey,
  type CachedLinkCard,
  type LinkCard,
  type LinkView,
  localizeCard,
  parseExternalKey,
} from "@audit/domain/components/links"
import { ValidationError } from "@audit/domain/errors"
import type { UserId } from "@audit/domain/ids"
import { Context, Deferred, Effect, Layer, Redacted } from "effect"
import { currentUser } from "../current-user.ts"
import type { ExternalTarget } from "../references.ts"
import { EventBus } from "../shared/event-bus.ts"
import { RateLimiter } from "../shared/rate-limiter.ts"
import { Secrets } from "../shared/secrets.ts"
import { InstanceSignals, SIGNALS_RECONNECTED } from "../shared/signals.ts"
import { publishComponentRealtime } from "./host.ts"

/** What a provider said of one key for one viewer, already checked by the runtime. */
export type LinkAnswer =
  | {
      readonly state: "visible"
      readonly card: CachedLinkCard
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
  ) => Effect.Effect<ReadonlyArray<{ readonly url: string; readonly card: CachedLinkCard }>>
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
  /**
   * What `userId` may know of each key, cards in `options.locale`. Unknown and malformed keys are
   * hidden. With `fromTab`, keys a provider must answer spend the person's budget
   * (`LINK_PROVIDER_BUDGET`); past it they are hidden until the window moves on.
   */
  readonly resolve: (
    userId: UserId,
    keys: ReadonlyArray<string>,
    options: ResolveOptions,
  ) => Effect.Effect<ReadonlyMap<string, LinkView>>
  /**
   * The picker: one provider's matches for `query`, as `userId` may see them. Each search spends
   * one answer of the person's budget with that provider; past it, nothing is found.
   */
  readonly search: (
    userId: UserId,
    componentId: string,
    linkId: string,
    query: string,
    limit: number,
    locale: string,
  ) => Effect.Effect<ReadonlyArray<LinkSearchResult>>
  /** Drops cached answers on this instance; `invalidateLinks` reaches all of them. */
  readonly forget: (change: LinkChange) => Effect.Effect<void>
  /**
   * Whose tabs on this instance show keys `change` (of provider `link`, `<component>:<link id>`)
   * touches, each with those keys: people whose tabs resolved them here within `WATCH_MS`. A
   * content change reaches those who were shown the card; a change of what someone may see
   * reaches that person (everyone, for `"*"`) whatever they were shown.
   */
  readonly watchers: (
    change: LinkChange,
    link: string,
  ) => ReadonlyArray<{ readonly userId: UserId; readonly keys: ReadonlyArray<string> }>
}

export interface ResolveOptions {
  /** The reader's language: a card's own texts (kind, status, field labels) are shown in it. */
  readonly locale: string
  /** Asked by the person's own open tab: spends their provider budget. */
  readonly fromTab?: boolean
}

export class LinkDirectory extends Context.Service<LinkDirectory, LinkDirectoryShape>()(
  "@audit/application/LinkDirectory",
) {}

/** Keys per provider call; a bigger batch is split. */
const PROVIDER_BATCH = 50
/**
 * Keys one person's tabs may have each provider answer per window; answers from the caches are
 * free. A screen of cards is at most 100 keys, and a provider's own allowance with its outside
 * service (GitHub's is 5,000 requests an hour) stays out of one person's reach.
 */
export const LINK_PROVIDER_BUDGET = { keys: 200, windowMs: 10 * 60_000 } as const
/** How long a key the provider gave no lasting answer for (left out, failed, `hidden` for 0 s) stays hidden. */
const MISS_MS = 60_000
/**
 * How long a tab that resolved a key is told of its changes. A tab that keeps a card on screen
 * longer resolves it again, which renews it.
 */
const WATCH_MS = 30 * 60_000
/** Cache sizes; past them the oldest entries go first. */
const MAX_CONTENT = 20_000
const MAX_VIEWERS = 5_000

interface Content {
  readonly card: CachedLinkCard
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

/** What a viewer may know of a key, its card not yet in their language. */
type Answered =
  | { readonly state: "visible"; readonly card: CachedLinkCard }
  | Exclude<LinkView, { readonly state: "visible" }>

const viewOf = (answer: LinkAnswer | undefined): Answered => {
  if (answer === undefined || answer.state === "hidden") return HIDDEN_LINK
  if (answer.state === "visible") return { state: "visible", card: answer.card }
  return { state: "connect", label: answer.label, path: answer.path }
}

export const makeLinkDirectory = (now: () => number = Date.now): LinkDirectoryShape => {
  const entries = new Map<string, LinkProviderEntry>()
  const content = new Map<string, Content>()
  const visibility = new Map<UserId, Map<string, Visibility>>()
  /** Provider answers spent per person and provider in the current window. */
  const budgets = new Map<string, { start: number; spent: number }>()
  /** Per key, whose tabs resolved it until when, and whether they were shown its card. */
  const watching = new Map<string, Map<UserId, { visible: boolean; expiresAt: number }>>()
  /** Calls in flight, per viewer and key: never shared between viewers. */
  const inFlight = new Map<string, Deferred.Deferred<Answered>>()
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

  /** Takes one answer from `userId`'s budget with `provider`; false when it is spent. */
  const spend = (userId: UserId, provider: string) => {
    const id = `${userId}\u0000${provider}`
    let budget = budgets.get(id)
    if (budget === undefined || now() - budget.start >= LINK_PROVIDER_BUDGET.windowMs) {
      budgets.delete(id)
      budget = { start: now(), spent: 0 }
      budgets.set(id, budget)
      capped(budgets, MAX_VIEWERS)
    }
    if (budget.spent >= LINK_PROVIDER_BUDGET.keys) return false
    budget.spent++
    return true
  }

  const viewerEntries = (userId: UserId) => {
    let seen = visibility.get(userId)
    if (seen === undefined) {
      seen = new Map()
      visibility.set(userId, seen)
      capped(visibility, MAX_VIEWERS)
    }
    return seen
  }

  const cached = (userId: UserId, key: string): Answered | undefined => {
    const known = liveContent(key)
    if (known !== undefined) {
      const seen = liveVisibility(userId, known.resource)
      if (seen !== undefined)
        return seen.visible ? { state: "visible", card: known.card } : HIDDEN_LINK
    }
    return liveVisibility(userId, keyResource(key))?.visible === false ? HIDDEN_LINK : undefined
  }

  const remember = (userId: UserId, key: string, answer: LinkAnswer | undefined) => {
    if (answer === undefined || (answer.state === "hidden" && answer.maxAgeMs <= 0)) {
      // No lasting answer: hidden for `MISS_MS`, so asking again and again costs one call.
      viewerEntries(userId).set(keyResource(key), { visible: false, expiresAt: now() + MISS_MS })
      return
    }
    if (answer.state === "connect" || answer.maxAgeMs <= 0) return
    const expiresAt = now() + answer.maxAgeMs
    const seen = viewerEntries(userId)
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
    waiting: ReadonlyMap<string, Deferred.Deferred<Answered>>,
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
        if (keep) remember(userId, key, answer)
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
    resolve: (userId, keys, options) =>
      Effect.gen(function* () {
        const views = new Map<string, Answered>()
        const waiting = new Map<string, Deferred.Deferred<Answered>>()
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
          if (options.fromTab === true && !spend(userId, `${parts.componentId}:${parts.linkId}`)) {
            // Not cached: the next screen asks again once the window has moved on.
            views.set(key, HIDDEN_LINK)
            continue
          }
          const deferred = yield* Deferred.make<Answered>()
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
        if (options.fromTab === true) {
          const expiresAt = now() + WATCH_MS
          for (const [key, view] of views) {
            if (!entries.has(key.split(":", 2).join(":"))) continue
            let watchers = watching.get(key)
            if (watchers === undefined) {
              watchers = new Map()
              watching.set(key, watchers)
              capped(watching, MAX_CONTENT)
            }
            watchers.delete(userId)
            watchers.set(userId, { visible: view.state === "visible", expiresAt })
            capped(watchers, MAX_VIEWERS)
          }
        }
        return new Map(
          [...views].map(([key, view]): [string, LinkView] => [
            key,
            view.state === "visible"
              ? { state: "visible", card: localizeCard(view.card, options.locale) }
              : view,
          ]),
        )
      }),
    search: (userId, componentId, linkId, query, limit, locale) =>
      Effect.gen(function* () {
        const entry = entries.get(`${componentId}:${linkId}`)
        if (entry?.search === undefined || !spend(userId, `${componentId}:${linkId}`)) return []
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
            : [
                {
                  url: item.url,
                  key: externalKey(componentId, linkId, local),
                  card: localizeCard(item.card, locale),
                },
              ]
        })
      }),
    forget: (change) =>
      Effect.sync(() => {
        generation++
        if ("viewer" in change) forgetViewer(change.viewer, change.keys)
        else forgetKeys(change.keys)
      }),
    watchers: (change, link) => {
      const at = now()
      const found = new Map<UserId, Array<string>>()
      const keys = change.keys ?? [...watching.keys()].filter((key) => key.startsWith(`${link}:`))
      for (const key of keys) {
        for (const [userId, watch] of watching.get(key) ?? []) {
          if (watch.expiresAt <= at) continue
          const told =
            "viewer" in change ? change.viewer === "*" || change.viewer === userId : watch.visible
          if (told) found.set(userId, [...(found.get(userId) ?? []), key])
        }
      }
      return [...found].map(([userId, theirs]) => ({ userId, keys: theirs }))
    },
  }
}

const SIGNAL = "links"

/**
 * The realtime topic a tab reloads cards on; its data is `{ keys }`, nothing else, and it goes
 * only to a person whose tabs resolved those keys (`LinkDirectoryShape.watchers`). Nobody else
 * learns a key, an address or when something changed.
 */
export const LINKS_TOPIC = "links.changed"

/** A signal's notice: a change of provider `link`'s answers. */
type LinkNotice = LinkChange & { readonly link: string }

/**
 * The directory, with every instance's invalidations applied to it, and the tabs that resolved
 * the changed keys on this instance told so. The subscription lasts as long as the layer.
 */
export const linkDirectoryLayer = Layer.effect(
  LinkDirectory,
  Effect.gen(function* () {
    const directory = makeLinkDirectory()
    const signals = yield* InstanceSignals
    const bus = yield* EventBus
    yield* signals.subscribe(SIGNAL, (data) =>
      Effect.gen(function* () {
        const notice = data as LinkNotice
        yield* directory.forget(notice)
        const componentId = notice.link.split(":")[0] as ComponentId
        for (const { userId, keys } of directory.watchers(notice, notice.link)) {
          // Small pushes: realtime data stays under 8 KB.
          for (let at = 0; at < keys.length; at += 15) {
            yield* publishComponentRealtime(componentId, { to: "user", userId }, LINKS_TOPIC, {
              keys: keys.slice(at, at + 15),
            }).pipe(Effect.provideService(EventBus, bus), Effect.orDie)
          }
        }
      }),
    )
    // Someone may have lost access while this instance heard nothing: ask the providers again.
    yield* signals.subscribe(SIGNALS_RECONNECTED, () => directory.forget({ viewer: "*" }))
    return directory
  }),
)

/** Drops `change` of provider `link` on every instance, each telling its tabs that show it. */
const invalidateLinks = (link: string, change: LinkChange) =>
  Effect.gen(function* () {
    // At once here, so the caller's next read is fresh even before the signal comes back.
    yield* (yield* LinkDirectory).forget(change)
    const signals = yield* InstanceSignals
    if (change.keys === undefined) return yield* signals.publish(SIGNAL, { ...change, link })
    // A notice carries a few kilobytes: a dozen keys at their longest.
    for (let at = 0; at < change.keys.length; at += 12) {
      yield* signals.publish(SIGNAL, { ...change, link, keys: change.keys.slice(at, at + 12) })
    }
  })

/**
 * A component's invalidation of its provider `linkId`'s keys (`keys`), or of what one viewer (or
 * everyone) may see (`viewer`). Every instance drops its cached answers and tells the tabs that
 * resolved the keys there to ask for them again.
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
      `${componentId}:${linkId}`,
      viewer === null
        ? { keys }
        : { viewer: viewer as UserId | "*", ...(change.keys === undefined ? {} : { keys }) },
    )
  })

const IMAGE_PURPOSE = "links:image"

/**
 * A card whose avatars load through the server's proxy: each address is sealed into the proxy's
 * path, so the proxy fetches only what a provider put on a card, never an address a browser
 * chose, and the browser never contacts the outside host.
 */
export const proxiedCard = <C extends CachedLinkCard>(card: C) =>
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

/** Rate limits per signed-in person: card batches and previews, picker searches, images. */
export const LINK_RATE_BUCKETS = {
  "links.resolve": { max: 600, windowMs: 60_000 },
  "links.search": { max: 120, windowMs: 60_000 },
  "links.image": { max: 600, windowMs: 60_000 },
} as const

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
